// `npm run deploy-landing [-- <folder>]`: publishes the built landing
// (dist/landing, `npm run build-landing`) into the folder the reverse proxy
// serves the bare domain from — the argument, else LANDING_DIR of the
// environment or of .env. The folder belongs to the user the installation
// runs as; the proxy only reads it (SETUP.md).
//
// The site stays whole for a reader at every moment: the files of static/
// go first (content-addressed names never change under a page that links
// them), then each page is written beside and renamed over its predecessor.
// Bundles of previous builds are left for a day — a page opened before the
// deploy still loads its console frames — then pruned. Nothing else in the
// folder is touched.

import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';

const SRC_DIR = path.resolve('dist', 'landing');
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

async function readTarget() {
  const argument = process.argv[2]?.trim();

  if (argument) {
    return path.resolve(argument);
  }

  const fromEnvironment = process.env.LANDING_DIR?.trim();

  if (fromEnvironment) {
    return path.resolve(fromEnvironment);
  }

  const file = await fs.readFile(path.resolve('.env')).catch(() => null);
  const fromFile = file ? (dotenv.parse(file).LANDING_DIR ?? '').trim() : '';

  return fromFile ? path.resolve(fromFile) : null;
}

async function filesOf(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  return entries.filter(entry => entry.isFile()).map(entry => entry.name);
}

async function publish(src, dir, name) {
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);

  await fs.copyFile(path.join(src, name), tmp);
  await fs.rename(tmp, path.join(dir, name));
}

const target = await readTarget();

if (!target) {
  throw new Error('deploy-landing: name the folder — `npm run deploy-landing -- <folder>` or LANDING_DIR in .env');
}

const pages = await filesOf(SRC_DIR).catch(() => {
  throw new Error('deploy-landing: dist/landing is missing — run `npm run build-landing` first');
});

if (!pages.includes('index.html')) {
  throw new Error('deploy-landing: dist/landing has no index.html — run `npm run build-landing` first');
}

if (pages.includes('frames.html')) {
  throw new Error('deploy-landing: dist/landing is a development build — run `npm run build-landing` first');
}

const staticSrc = path.join(SRC_DIR, 'static');
const staticDir = path.join(target, 'static');
const assets = await filesOf(staticSrc);

await fs.mkdir(staticDir, { recursive: true });

for (const name of assets) {
  await publish(staticSrc, staticDir, name);
}

for (const name of pages) {
  await publish(SRC_DIR, target, name);
}

const keep = new Set(assets);
const now = Date.now();
let pruned = 0;

for (const name of await filesOf(staticDir)) {
  if (keep.has(name)) {
    continue;
  }

  const stats = await fs.stat(path.join(staticDir, name)).catch(() => null);

  if (stats && now - stats.mtimeMs > PRUNE_AFTER_MS) {
    await fs.rm(path.join(staticDir, name), { force: true });
    pruned += 1;
  }
}

console.log(`deploy-landing: ${pages.length} pages and ${assets.length} static files → ${target}${pruned > 0 ? `, ${pruned} old files pruned` : ''}`);
