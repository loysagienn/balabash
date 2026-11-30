// Publication management (step 4 of the /apps plan): the session-gated
// surface of the main domain. Existence of an app is ONLY the folder in the
// workspace file area (design №9) — these functions flip the publication
// fact in postgres and enumerate apps by scanning for manifests. Nothing
// here ever writes the file area.

import path from 'node:path';
import fs from 'node:fs/promises';
import { prisma } from '../db/client.ts';
import { WorkspacePathError, sanitizeRelPath } from '../workspace/files.ts';
import { workspaceFilesDir } from '../workspace/layout.ts';
import { APP_MANIFEST_FILENAME, readAppManifest } from './manifest.ts';
import { registryMutation, type RegistryAuthor } from '../core/registry-events.ts';
import { ownerAppUrl } from './urls.ts';

// What a rejected call ran into: the call itself (a malformed or reserved
// value), a thing that is not there, or the state of things as they are.
export type AppManagementErrorCode = 'bad_request' | 'not_found' | 'conflict';

// The user-facing message of a rejected management call (a 400, not a 500).
// The code is for an edge that tells the refusals apart (the capability
// catalog, src/tree/workspace-apps.ts); the web API answers 400 to them all.
export class AppManagementError extends Error {
  code: AppManagementErrorCode;

  constructor(message: string, code: AppManagementErrorCode = 'bad_request') {
    super(message);
    this.code = code;
  }
}

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

// The path branches of the apps domain router: a published slug must never
// shadow them (design №8). The router matches these branches first anyway —
// this list keeps the invariant visible at publish time too. `static` and
// `privacy` are not branches of the router: they are the paths of the apps
// domain an installation's reverse proxy may answer itself (the files of a
// site at the domain's root, its privacy policy), where a published app
// would never be reached.
const RESERVED_SLUGS = new Set(['apps', 'auth', 'platform', 'static', 'privacy']);

// Scan caps in the walkFiles spirit (indexer.ts): a runaway tree must not
// hang the management API. An app folder itself is a leaf — no app-in-app.
// The walk is breadth-first and depth-capped so that one huge project tree
// (thousands of data folders deep inside) cannot starve the shallow app
// folders of every other project: by the time the budget runs out, every
// folder up to the last fully visited level has been seen.
const MAX_SCANNED_DIRS = 4000;
const MAX_APP_DEPTH = 6;

export type AppListing = {
  /** Workspace-relative path of the app folder. */
  path: string;
  /** Manifest identity, or null when the manifest does not parse. */
  name: string | null;
  description: string | null;
  /** The manifest problem, when there is one. */
  manifestError: string | null;
  /** Published slug, or null. */
  slug: string | null;
  /** The owner page: https://<CONSOLE_DOMAIN>/apps/<path> (urls.ts). */
  ownerUrl: string;
};

function isSkippedName(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules';
}

/**
 * Breadth-first walk of the file area collecting app folders (folders with a
 * manifest). Returns the folders found and whether the walk was complete —
 * false when the directory budget ran out, in which case apps deeper than
 * the last fully visited level may be missing.
 */
async function collectAppDirs(rootDir: string): Promise<{ appDirs: string[]; complete: boolean }> {
  const appDirs: string[] = [];
  let queue: string[] = [''];
  let budget = MAX_SCANNED_DIRS;

  for (let depth = 0; depth <= MAX_APP_DEPTH && queue.length; depth += 1) {
    const nextLevel: string[] = [];

    for (const relPrefix of queue) {
      if (budget <= 0) {
        return { appDirs, complete: false };
      }

      budget -= 1;

      let entries;

      try {
        entries = await fs.readdir(path.join(rootDir, relPrefix), { withFileTypes: true });
      } catch {
        continue; // vanished mid-walk — the filesystem is the source of truth
      }

      if (relPrefix && entries.some(entry => entry.isFile() && entry.name === APP_MANIFEST_FILENAME)) {
        appDirs.push(relPrefix);

        continue;
      }

      if (depth === MAX_APP_DEPTH) {
        continue; // deeper folders are never apps by the platform's rule
      }

      for (const entry of entries) {
        if (entry.isDirectory() && !isSkippedName(entry.name)) {
          nextLevel.push(relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
        }
      }
    }

    queue = nextLevel;
  }

  return { appDirs, complete: true };
}

/** Every app folder of the user's file area, joined with publication facts. */
export async function listApps(workspaceId: string): Promise<AppListing[]> {
  const { appDirs, complete } = await collectAppDirs(workspaceFilesDir(workspaceId));

  if (!complete) {
    console.warn(`[apps] workspace ${workspaceId}: app scan hit the ${MAX_SCANNED_DIRS}-directory cap; apps in deep folders may be missing from the list`);
  }

  const publications = await prisma.appPublication.findMany({ where: { workspaceId } });
  const slugByPath = new Map(publications.map(row => [row.path, row.slug]));

  const listings: AppListing[] = [];

  for (const appPath of appDirs.sort()) {
    const manifest = await readAppManifest(workspaceId, appPath);

    if (manifest.status === 'absent') {
      continue; // vanished between the walk and the read
    }

    listings.push({
      path: appPath,
      name: manifest.status === 'ok' ? manifest.manifest.name : null,
      description: manifest.status === 'ok' ? manifest.manifest.description : null,
      manifestError: manifest.status === 'invalid' ? manifest.error : null,
      slug: slugByPath.get(appPath) ?? null,
      ownerUrl: ownerAppUrl(appPath),
    });
  }

  return listings;
}

function sanitizeAppPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new AppManagementError('path is required');
  }

  try {
    return sanitizeRelPath(rawPath.trim());
  } catch (error) {
    throw new AppManagementError(error instanceof WorkspacePathError ? error.message : 'Invalid path');
  }
}

/**
 * Publishes the app folder under the slug. The folder must be a valid app
 * right now — publishing a broken manifest is refused with the reason (this
 * is the owner edge; the public edge never shows it).
 */
export async function publishApp(
  workspaceId: string,
  rawPath: unknown,
  rawSlug: unknown,
  author: RegistryAuthor = { kind: 'user', workspaceId },
): Promise<{ slug: string; path: string }> {
  const appPath = sanitizeAppPath(rawPath);

  const slug = typeof rawSlug === 'string' ? rawSlug.trim().toLowerCase() : '';

  if (!SLUG_PATTERN.test(slug)) {
    throw new AppManagementError('slug must be 1–64 chars of [a-z0-9-], not starting or ending with "-"');
  }

  if (RESERVED_SLUGS.has(slug)) {
    throw new AppManagementError(`"${slug}" is a reserved name — pick another slug`);
  }

  const manifest = await readAppManifest(workspaceId, appPath);

  if (manifest.status === 'absent') {
    throw new AppManagementError(`${appPath} is not an app: no ${APP_MANIFEST_FILENAME} there`, 'not_found');
  }

  if (manifest.status === 'invalid') {
    throw new AppManagementError(`The app's manifest is broken — fix it before publishing: ${manifest.error}`, 'conflict');
  }

  const existingByPath = await prisma.appPublication.findUnique({ where: { workspaceId_path: { workspaceId, path: appPath } } });

  if (existingByPath) {
    throw new AppManagementError(
      existingByPath.slug === slug
        ? `Already published as "${existingByPath.slug}"`
        : `Already published as "${existingByPath.slug}" — unpublish first to change the slug`,
      'conflict',
    );
  }

  let row;

  try {
    row = await registryMutation(async (tx, journal) => {
      const created = await tx.appPublication.create({ data: { workspaceId, path: appPath, slug } });

      // The event is authored by whoever published: the operator from the
      // owner edge (the session API — the default), or the thread that
      // asked for it.
      await journal(
        'app.published',
        { path: created.path, slug: created.slug, name: manifest.manifest.name, description: manifest.manifest.description },
        author,
      );

      return created;
    });
  } catch (error) {
    // The slug unique constraint: taken by any workspace (including a racing
    // publish). The message deliberately does not say by whom.
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      throw new AppManagementError(`The slug "${slug}" is taken — pick another one`, 'conflict');
    }

    throw error;
  }

  return { slug: row.slug, path: row.path };
}

/** Unpublishes by path or by slug (whichever is given); ownership-scoped. */
export async function unpublishApp(
  workspaceId: string,
  rawPath: unknown,
  rawSlug: unknown,
  author: RegistryAuthor = { kind: 'user', workspaceId },
): Promise<{ slug: string; path: string }> {
  if (typeof rawSlug === 'string' && rawSlug.trim()) {
    const slug = rawSlug.trim().toLowerCase();
    const row = await prisma.appPublication.findUnique({ where: { slug } });

    if (!row || row.workspaceId !== workspaceId) {
      throw new AppManagementError(`Nothing is published as "${slug}"`, 'not_found');
    }

    return unpublishRow(row, author);
  }

  const appPath = sanitizeAppPath(rawPath);
  const row = await prisma.appPublication.findUnique({ where: { workspaceId_path: { workspaceId, path: appPath } } });

  if (!row) {
    throw new AppManagementError(`${appPath} is not published`, 'not_found');
  }

  return unpublishRow(row, author);
}

async function unpublishRow(row: { id: string; slug: string; path: string }, author: RegistryAuthor): Promise<{ slug: string; path: string }> {
  await registryMutation(async (tx, journal) => {
    await tx.appPublication.delete({ where: { id: row.id } });
    await journal('app.unpublished', { path: row.path, slug: row.slug }, author);
  });

  return { slug: row.slug, path: row.path };
}
