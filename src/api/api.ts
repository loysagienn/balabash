// The /api namespace: JSON over the session, the second interface's server
// side. The workspaceId comes ONLY from the session — no endpoint accepts it from
// the request. Bodies cross the wire through serialize-json in both
// directions (bigint/Date survive), errors share one shape
// ({error: {code, message}}), and an unmatched /api path answers JSON 404
// instead of falling through to other middleware.

import { createReadStream } from 'node:fs';
import fs, { stat } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { Readable } from 'node:stream';
import Router from '@koa/router';
import { Api } from 'grammy';
import type { Context, Next } from 'koa';
import { prisma } from '../db/client.ts';
import { config } from '../config/index.ts';
import { prepareObject } from '../utils/serialize-json.ts';
import { parseJsonBody } from './json-body.ts';
import { SettingsError, parseSettingsPatch, parseUserPatch } from './settings.ts';
import { joinConsoleUser, readUser, setUserName, webIdentity } from '../users/index.ts';
import type { UserIdentity } from '../core/event-types.ts';
import { BOT_API_TIMEOUT_MS, createTelegramFacts } from './telegram-facts.ts';
import { countThreadsAt, ensureOperatorWorkspace, getMainThread, getThread, listThreads } from '../core/threads.ts';
import { getEventsAfter, listThreadEvents } from '../core/events.ts';
import { getLiveHub } from '../core/live.ts';
import { appendEvent, appendEventIn, logTransaction } from '../core/append.ts';
import { notifyAppended } from '../core/live.ts';
import { clearDraftIn, draftSignals, readDraft, signalDraft, writeDraft } from '../drafts/index.ts';
import type { DraftRecord } from '../drafts/index.ts';
import { registryMutation } from '../core/registry-events.ts';
import { AGENT_ASK, AGENT_ASK_RESOLVED, THREAD_CANCEL, THREAD_DECIDE, THREAD_FINISH, THREAD_INTERRUPT, THREAD_PAUSE } from '../core/envelope.ts';
import { fileContentBlock, messageFile } from '../core/file-blocks.ts';
import type { FileRef, Thread, ThreadStatus } from '../core/contract.ts';
import { WorkspacePathError, fileNodeOf, guessContentType, listDir, placeUpload, receiveUpload, replaceFileContent, resolveFilePath, sanitizeRelPath, statFile, statWritable, uploadFolder, withFileWriteLock } from '../workspace/files.ts';
import type { UploadMode } from '../workspace/files.ts';
import { BodyTooLargeError, clientLeft, declaredLength, isNoSpace, limitedBody } from './upload-body.ts';
import { UPLOAD_MAX_BYTES } from '../utils/file-names.ts';
import { FileNotFoundError, getFile, getWorkspaceFile, ingestFile, openFileContent } from '../files/index.ts';
import type { StorageBody } from '../files/storage.ts';
import { verifyDownloadLink } from '../files/storage/local.ts';
import { forgetExternalServerSecrets, getExternalServerSecretRequest, isExternalSecretServer, openExternalServerCredentialsRequest, provisionExternalServerSecrets } from '../capabilities/external-secrets.ts';
import { connectorStatuses } from '../tree/connectors.ts';
import { getAccountService, refreshSecretServices, listSecretServices, type SecretService } from '../capabilities/connections/services.ts';
import { ConnectionError, disconnectConnection, getAccountKeyRequest, getOauthClientRequest, getWorkspaceConnection, openOauthClientRequest, provisionAccountKey, provisionOauthClient, reconnectConnection, renameConnection, startConnection, connectionView } from '../capabilities/connections/index.ts';
import { AppManagementError, listApps, publishApp, unpublishApp } from '../apps/management.ts';
import { ProjectError, archiveProject, createProject, parseProjectInput, parseProjectPatch, unarchiveProject, updateProject } from '../projects/mutations.ts';
import { projectView } from '../projects/store.ts';
import {
  BrowserError,
  EXTENSION_ARCHIVE,
  browserSignals,
  disableUserBrowser,
  disconnectUserBrowser,
  enableUserBrowser,
  extensionVersion,
  isBrowserConnected,
  isBrowserOutdated,
  listBrowsers,
  renameUserBrowser,
  requestBrowserPairing,
} from '../browser-link/index.ts';
import type { BrowserRecord } from '../browser-link/index.ts';
import { EXTENSION_ID } from '../browser-link/protocol.ts';
import { ScheduleError, createTask, deleteTask, runTask } from '../schedule/commands.ts';
import { parseTaskInput } from '../schedule/input.ts';
import { findRunPosition, getRun, latestRuns, listRuns } from '../schedule/journal.ts';
import { taskView } from '../schedule/view.ts';
import { publicAppsBase } from '../apps/urls.ts';
import { consumeAuthCode, createAuthCode } from './auth-codes.ts';
import { getSession, listSessionWorkspaces, requestedWorkspace, resolveWorkspace, signInWorkspace, signOutWorkspace } from './session.ts';
import type { SessionModel } from '../../prisma-generated/models.ts';
import { createEventStreamHandler } from './event-stream.ts';
import { planLimits } from '../harness/claude-sdk/plan-limits.ts';
import { codexPlanLimits } from '../harness/codex-sdk/plan-limits.ts';
import { buildSnapshot, readSystemLogPage } from './snapshot.ts';
import { buildSystem } from './system.ts';
import { checkMutationOrigin } from './origin.ts';
import type {
  ApiErrorBody,
  AppsResponse,
  BrowserPairingResponse,
  BrowserResponse,
  BrowserView,
  BrowsersResponse,
  ConnectLinkResponse,
  ForgetInstallationSecretsResponse,
  InstallationSecretRequestResponse,
  OauthClientRequestResponse,
  InstallationServiceView,
  InstallationServicesResponse,
  ConnectionResponse,
  CreateProjectResponse,
  CreateTaskResponse,
  DeleteTaskResponse,
  DraftConflictErrorBody,
  DraftResponse,
  DraftView,
  FileMetaResponse,
  ScheduleRunResponse,
  ScheduleRunsResponse,
  LatestScheduleRunsResponse,
  RunTaskResponse,
  ProjectResponse,
  PublicationResponse,
  LimitsResponse,
  LlmRequestsResponse,
  LogoutResponse,
  MeResponse,
  UserResponse,
  UserView,
  NamesView,
  PostThreadMessageResponse,
  ThreadCommandResponse,
  ProvisionSecretsResponse,
  SecretRequestResponse,
  SecretRequestView,
  LoginSource,
  SettingsFactsResponse,
  SignedInWorkspaceView,
  SettingsResponse,
  SystemLogResponse,
  SystemResponse,
  TelegramView,
  ThreadEventsResponse,
  ThreadResponse,
  ThreadsResponse,
  WorkspaceNodeResponse,
  WorkspaceUploadResponse,
  WorkspaceWriteResponse,
  WorkspacesResponse,
  UploadFileResponse,
} from './contract.ts';

function sendError(ctx: Context, status: number, code: string, message: string): void {
  ctx.status = status;
  ctx.body = prepareObject({ error: { code, message } });
}

// The JSON body of a mutation, or null after a 400 was sent: an empty body
// is {}, a JSON object passes, malformed JSON and a non-object body
// (array, null, scalar) are refused — a corrupted body must not read as an
// empty one (an empty PATCH /projects/:id is a legitimate touch). The rule
// itself is parseJsonBody (json-body.ts, pure, tested).
async function readJsonBody(ctx: Context): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];

  for await (const chunk of ctx.req) {
    chunks.push(chunk as Buffer);
  }

  const result = parseJsonBody(Buffer.concat(chunks).toString('utf8'));

  if (!result.ok) {
    sendError(ctx, 400, 'bad_request', result.message);

    return null;
  }

  return result.body;
}

// Session gate for every endpoint except the code exchange itself. The
// session row always carries a workspaceId (anonymous sessions are never
// created — session.ts), but the column is nullable — the guard re-checks.
// The request acts in one workspace of the session (session.ts, "Several
// workspaces"): the one it names, or the primary one; naming a workspace
// this browser is not signed in to is a 401 of its own code — the tab's
// workspace is gone, the browser's session is not. The user of the session
// is the author of what the request writes (ctx.state.userId).
async function gate(ctx: Context, next: Next, { fallbackToPrimary }: { fallbackToPrimary: boolean }): Promise<void> {
  const session = await getSession(ctx);

  if (!session || !session.workspaceId) {
    sendError(ctx, 401, 'unauthorized', 'No valid session');

    return;
  }

  const requested = requestedWorkspace(ctx);
  const workspaceId = (await resolveWorkspace(session, requested)) ?? (fallbackToPrimary ? session.workspaceId : null);

  if (!workspaceId) {
    sendError(ctx, 401, 'workspace_signed_out', 'This browser is not signed in to that workspace');

    return;
  }

  ctx.state.session = session;
  ctx.state.workspaceId = workspaceId;
  ctx.state.userId = session.userId;
  await next();
}

// The identity the request's writes carry: the user of the session and
// their name as of now (src/users).
async function requestIdentity(ctx: Context): Promise<UserIdentity> {
  const userId = ctx.state.userId as string;

  return webIdentity((await readUser(userId)) ?? { userId, displayName: null });
}

function requireSession(ctx: Context, next: Next): Promise<void> {
  return gate(ctx, next, { fallbackToPrimary: false });
}

// /api/me — the console's first call: a tab whose remembered workspace is
// no longer signed in learns the one it is in now instead of a refusal.
function requireSessionOrPrimary(ctx: Context, next: Next): Promise<void> {
  return gate(ctx, next, { fallbackToPrimary: true });
}

// The bound telegram group's title — the workspace name of /api/me while
// none is stored (the Workspace row itself is empty by design) — and the facts
// of the Telegram card of Settings come from the Bot API through
// telegram-facts.ts: cached, under a short deadline, a failure degrades to
// null, never to an error or a long wait. Telegram is an optional channel:
// the Bot API client is created lazily so a boot without the token never
// touches it, and the client's own timeout is set below grammY's default of
// 500 seconds for the day the deadline's abort is not honoured.
let telegramApi: Api | null = null;
type GrammySignal = Parameters<Api['getMe']>[0];

const telegramFacts = createTelegramFacts({
  client: () => {
    if (!config.telegramEnabled) {
      return null;
    }

    const api = (telegramApi ??= new Api(config.telegramBotToken, { timeoutSeconds: Math.ceil(BOT_API_TIMEOUT_MS / 1000) }));

    // grammY types the signal through its abort-controller shim; at run
    // time it listens to the native AbortSignal the facts hand it.
    return { getChat: (chatId, signal) => api.getChat(chatId, signal as GrammySignal), getMe: signal => api.getMe(signal as GrammySignal) };
  },
  readGroup: workspaceId => prisma.telegramGroup.findUnique({ where: { workspaceId }, select: { chatId: true, updatedAt: true } }),
});

function getGroupTitle(workspaceId: string): Promise<string | null> {
  return telegramFacts.groupTitle(workspaceId);
}

function readTelegramView(workspaceId: string): Promise<TelegramView> {
  return telegramFacts.view(workspaceId);
}

// --------------------------------------------------------------------------
// Query-parameter parsing for the window endpoints. Everything is optional;
// anything present but malformed is a 400, not a silent default.

const THREAD_STATUSES: ThreadStatus[] = ['active', 'completed', 'failed', 'cancelled'];
// The longest agent name or search text GET /threads accepts.
const THREAD_FILTER_MAX = 200;
const LIST_LIMIT_DEFAULT = 100;
const LIST_LIMIT_MAX = 500;

function queryValue(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

// undefined = absent, null = present but unparseable.
function parseDateParam(value: string | undefined): Date | null | undefined {
  if (value === undefined) {
    return undefined;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

// null = present but unparseable / out of range.
function parseLimitParam(value: string | undefined): number | null {
  if (value === undefined) {
    return LIST_LIMIT_DEFAULT;
  }

  if (!/^\d+$/.test(value)) {
    return null;
  }

  const limit = Number(value);

  return limit >= 1 && limit <= LIST_LIMIT_MAX ? limit : null;
}

// The ownership boundary of the workspace window lives HERE, on the API
// edge: the core facades (getThread, listThreadEvents) deliberately do not
// check it. A thread of another workspace and a missing thread answer
// identically — 404, no existence oracle.
async function requireOwnThread(ctx: Context, id: string): Promise<Thread | null> {
  const thread = await getThread(id);

  if (!thread || thread.workspaceId !== ctx.state.workspaceId) {
    sendError(ctx, 404, 'not_found', 'No such thread');

    return null;
  }

  return thread;
}

const router = new Router({ prefix: '/api' });

// The login code without any channel: the /login page asks for one (the
// user types the word "console" into the code field), the server mints it
// for the operator's workspace and prints it to its own stdout — the
// operator reads it from the process log (ssh, the supervisor's terminal).
// The response carries nothing: anyone who can reach the page may press the
// button, only whoever can read the log learns the code, and an extra
// request merely rotates it (one active code per workspace). The throttle keeps
// a stranger from flooding the log.
const CONSOLE_CODE_MIN_INTERVAL_MS = 10 * 1000;
let lastConsoleCodeAt = 0;

router.post('/auth/console-code', async ctx => {
  const now = Date.now();

  if (now - lastConsoleCodeAt < CONSOLE_CODE_MIN_INTERVAL_MS) {
    ctx.set('retry-after', String(Math.ceil((CONSOLE_CODE_MIN_INTERVAL_MS - (now - lastConsoleCodeAt)) / 1000)));
    sendError(ctx, 429, 'rate_limited', 'A login code was printed moments ago — look at the server log');

    return;
  }

  lastConsoleCodeAt = now;

  const mainThread = await ensureOperatorWorkspace();
  const operator = await joinConsoleUser(mainThread.workspaceId);
  const code = createAuthCode({ workspaceId: mainThread.workspaceId, userId: operator.userId }, 'console');

  console.log(`[web] login code for the operator workspace (one-time, valid 10 minutes): ${code}`);

  ctx.status = 204;
});

router.post('/auth', async ctx => {
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }
  const code = typeof body.code === 'string' ? body.code : '';
  const consumed = code ? consumeAuthCode(code) : null;

  if (!consumed) {
    sendError(ctx, 401, 'invalid_code', 'The code is invalid or expired — request a new one');

    return;
  }

  // A browser already signed in as this user adds the workspace to its
  // session.
  await signInWorkspace(ctx, { workspaceId: consumed.workspaceId, userId: consumed.userId }, consumed.source);

  ctx.body = prepareObject(await buildMeResponse(consumed.workspaceId, consumed.userId));
});

// The name as the console shows it: the stored workspace name wins over
// the group's title (and spares the Bot API call).
type StoredNames = { workspaceName: string | null };

function namesOf(workspace: StoredNames | null, groupTitle: string | null): NamesView {
  return { workspaceName: workspace?.workspaceName ?? groupTitle };
}

async function readNames(workspaceId: string): Promise<NamesView> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { workspaceName: true } });

  return namesOf(workspace, workspace?.workspaceName ? null : await getGroupTitle(workspaceId));
}

// The user of the session as `me` words them; a row gone from under a
// live session reads as a nameless user rather than a refusal.
async function readUserView(userId: string): Promise<UserView> {
  const user = await readUser(userId);

  return { userId, displayName: user?.displayName ?? null };
}

async function buildMeResponse(workspaceId: string, userId: string): Promise<MeResponse> {
  const [names, mainThread, user] = await Promise.all([readNames(workspaceId), getMainThread(workspaceId), readUserView(userId)]);

  return { workspaceId, ...names, mainThreadId: mainThread?.id ?? null, user };
}

router.get('/me', requireSessionOrPrimary, async ctx => {
  ctx.body = prepareObject(await buildMeResponse(ctx.state.workspaceId as string, ctx.state.userId as string));
});

// The user's own name (src/users): a row of the user, not of the workspace
// — no event, the answer is the user as `me` words them.
router.patch('/user', requireSession, async ctx => {
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  let patch;

  try {
    patch = parseUserPatch(body);
  } catch (error) {
    if (error instanceof SettingsError) {
      sendError(ctx, 400, 'bad_request', error.message);

      return;
    }

    throw error;
  }

  const userId = ctx.state.userId as string;
  const user = patch.displayName === undefined ? await readUserView(userId) : await setUserName(userId, patch.displayName);
  const response: UserResponse = { user: { userId: user.userId, displayName: user.displayName } };

  ctx.body = prepareObject(response);
});

// The workspaces of this browser (the switcher, Settings): names as /me
// words them, in the order they were signed in to.
router.get('/workspaces', requireSession, async ctx => {
  const session = ctx.state.session as SessionModel;
  const rows = await listSessionWorkspaces(session.id);
  const workspaces = await Promise.all(
    rows.map(
      async (row): Promise<SignedInWorkspaceView> => ({
        workspaceId: row.workspaceId,
        ...(await readNames(row.workspaceId)),
        signedInAt: row.createdAt,
        loginSource: loginSourceOf(row.loginSource),
      }),
    ),
  );
  const response: WorkspacesResponse = { current: ctx.state.workspaceId as string, workspaces };

  ctx.body = prepareObject(response);
});

// The facts of Settings beside the names: the Telegram binding, the
// schedule's time zone, this browser's session. None is an event of the log
// — the console reads them by place (TanStack Query), never from the
// snapshot. The session is the one behind the request's cookie: its facts
// are the facts of this browser, which is why they are not part of `me`
// (a projection of the workspace the tail keeps fresh).
router.get('/settings', requireSession, async ctx => {
  const session = ctx.state.session as SessionModel;
  const facts: SettingsFactsResponse = {
    telegram: await readTelegramView(ctx.state.workspaceId as string),
    scheduleTimezone: config.scheduleTimezone,
    session: { createdAt: session.createdAt, userAgent: session.userAgent ?? '', loginSource: loginSourceOf(session.loginSource) },
  };

  ctx.body = prepareObject(facts);
});

// The column holds what createUserSession wrote; a value the contract does
// not name (none is written today) reads as unknown rather than leaking.
function loginSourceOf(value: string | null): LoginSource | null {
  return value === 'telegram' || value === 'console' ? value : null;
}

// The names of Settings. The rule of the body is parseSettingsPatch
// (settings.ts, pure, tested); the row is the user's own, so there is no
// ownership to check. A change journals settings.updated in the row's
// transaction (registryMutation: the row and the event commit together,
// seq under the row lock, so two saves reach the log in the order they
// reached the row) with the effective names — the ones this call answers
// — and every open tab folds them into its `me`; the answer names the
// event's seq, so the saving tab applies it only ahead of what its tail
// already brought. The group's title the cleared workspace name falls back
// to is fetched before the transaction (a Bot API call does not belong
// inside one). An empty patch changes nothing and journals nothing.
router.patch('/settings', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  let patch;

  try {
    patch = parseSettingsPatch(body);
  } catch (error) {
    if (error instanceof SettingsError) {
      sendError(ctx, 400, 'bad_request', error.message);

      return;
    }

    throw error;
  }

  let response: SettingsResponse;

  if (Object.keys(patch).length > 0) {
    // Needed unless the patch itself names the workspace.
    const groupTitle = patch.workspaceName ? null : await getGroupTitle(workspaceId);

    response = await registryMutation(async (tx, journal) => {
      const workspace = await tx.workspace.update({ where: { id: workspaceId }, data: patch, select: { workspaceName: true } });
      const settings = namesOf(workspace, groupTitle);
      const seq = await journal('settings.updated', settings, { kind: 'user', workspaceId });

      return { settings, seq };
    });
  } else {
    response = { settings: await readNames(workspaceId), seq: null };
  }

  ctx.body = prepareObject(response);
});

// Signs this browser out of the request's workspace only; the others stay.
router.post('/logout', requireSession, async ctx => {
  const signedIn = await signOutWorkspace(ctx, ctx.state.session as SessionModel, ctx.state.workspaceId as string);
  const response: LogoutResponse = { ok: true, signedIn };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// The console's starting state and its live tail (src/api/snapshot.ts,
// src/api/event-stream.ts): the store hydrates from the snapshot and follows
// the log from asOfSeq through the stream.

router.get('/snapshot', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;

  ctx.body = prepareObject(await buildSnapshot(workspaceId, () => buildMeResponse(workspaceId, ctx.state.userId as string)));
});

const eventStream = createEventStreamHandler({
  hub: getLiveHub(),
  readAfter: (seq, limit) => getEventsAfter(seq, { limit }),
  drafts: draftSignals,
  browsers: browserSignals,
});

router.get('/events/stream', requireSession, ctx => eventStream(ctx));

// --------------------------------------------------------------------------
// The workspace window (read-only): threads and their event feeds.

router.get('/threads', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;

  const status = queryValue(ctx.query.status);

  if (status !== undefined && !THREAD_STATUSES.includes(status as ThreadStatus)) {
    sendError(ctx, 400, 'bad_request', `status must be one of: ${THREAD_STATUSES.join(', ')}`);

    return;
  }

  const parentId = queryValue(ctx.query.parentId);
  const projectId = queryValue(ctx.query.projectId);
  const agent = queryValue(ctx.query.agent);
  const q = queryValue(ctx.query.q)?.trim();

  if ((agent !== undefined && agent.length > THREAD_FILTER_MAX) || (q !== undefined && q.length > THREAD_FILTER_MAX)) {
    sendError(ctx, 400, 'bad_request', `agent and q must be at most ${THREAD_FILTER_MAX} characters`);

    return;
  }

  const createdAtGte = parseDateParam(queryValue(ctx.query.createdAtGte));
  const createdAtLte = parseDateParam(queryValue(ctx.query.createdAtLte));

  if (createdAtGte === null || createdAtLte === null) {
    sendError(ctx, 400, 'bad_request', 'createdAtGte/createdAtLte must be valid ISO date-times');

    return;
  }

  const before = queryValue(ctx.query.before);

  if (before !== undefined && !/^\d+$/.test(before)) {
    sendError(ctx, 400, 'bad_request', 'before must be a decimal thread createdSeq cursor');

    return;
  }

  const limit = parseLimitParam(queryValue(ctx.query.limit));

  if (limit === null) {
    sendError(ctx, 400, 'bad_request', `limit must be an integer between 1 and ${LIST_LIMIT_MAX}`);

    return;
  }

  // Newest first, cursor by createdSeq: unique per thread, so equal
  // createdAt timestamps cannot duplicate or skip rows across pages.
  const filters = {
    // The literal "null" selects root threads (no parent).
    ...(parentId !== undefined ? { parentId: parentId === 'null' ? null : parentId } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(q ? { q } : {}),
    ...(createdAtGte !== undefined ? { createdAtGte } : {}),
    ...(createdAtLte !== undefined ? { createdAtLte } : {}),
  };
  // The counts ride with the first page only: the set does not change
  // between pages, and later pages are the scroll of the same list.
  const [threads, counted] = await Promise.all([
    listThreads(workspaceId, {
      ...filters,
      ...(status !== undefined ? { status: status as ThreadStatus } : {}),
      ...(before !== undefined ? { beforeCreatedSeq: BigInt(before) } : {}),
      limit,
      order: 'desc',
    }),
    before === undefined ? countThreadsAt(workspaceId, filters) : undefined,
  ]);

  const response: ThreadsResponse = {
    threads,
    nextCursor: threads.length === limit ? threads[threads.length - 1]!.createdSeq : null,
    ...(counted ? { counts: counted.counts, countsAsOfSeq: counted.asOfSeq } : {}),
  };

  ctx.body = prepareObject(response);
});

router.get('/threads/:id', requireSession, async ctx => {
  const thread = await requireOwnThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const response: ThreadResponse = { thread };

  ctx.body = prepareObject(response);
});

router.get('/threads/:id/events', requireSession, async ctx => {
  const thread = await requireOwnThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const before = queryValue(ctx.query.before);
  const after = queryValue(ctx.query.after);

  if ((before !== undefined && !/^\d+$/.test(before)) || (after !== undefined && !/^\d+$/.test(after))) {
    sendError(ctx, 400, 'bad_request', 'before/after must be a decimal event seq cursor');

    return;
  }

  if (before !== undefined && after !== undefined) {
    sendError(ctx, 400, 'bad_request', 'before and after are exclusive');

    return;
  }

  const limit = parseLimitParam(queryValue(ctx.query.limit));

  if (limit === null) {
    sendError(ctx, 400, 'bad_request', `limit must be an integer between 1 and ${LIST_LIMIT_MAX}`);

    return;
  }

  // Cursor by the global seq: unique and insert-ordered, so events sharing
  // a createdAt timestamp page deterministically. Newest first for history
  // (before), oldest first for the live tail (after).
  const events = await listThreadEvents(thread.id, {
    ...(before !== undefined ? { beforeSeq: BigInt(before) } : {}),
    ...(after !== undefined ? { afterSeq: BigInt(after) } : {}),
    limit,
  });

  const response: ThreadEventsResponse = {
    events,
    nextCursor: events.length === limit ? events[events.length - 1]!.seq : null,
  };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// The web chat's inbound: a user.message into one of the session's threads.
// The same canonical event every channel writes (Telegram, CCR) — the
// router wakes the thread's run; the coordinator rises lazily for the main
// thread. The identity is the user of the session (requestIdentity), the
// source marks the channel for adapters and renderers.

const MESSAGE_TEXT_MAX_CHARS = 20_000;
const MESSAGE_FILES_MAX = 20;

// The files of a message: the stored files of the session's workspace,
// each by the rule of every model- and user-facing lookup (getWorkspaceFile — a
// foreign file and a missing one are the same refusal). The refused ids
// come back to name the chips that were not accepted.
async function messageFiles(workspaceId: string, fileIds: string[]): Promise<{ files: FileRef[]; refused: string[] }> {
  const files: FileRef[] = [];
  const refused: string[] = [];

  for (const fileId of fileIds) {
    try {
      files.push(await getWorkspaceFile(workspaceId, fileId));
    } catch (error) {
      if (!(error instanceof FileNotFoundError)) {
        throw error;
      }

      refused.push(fileId);
    }
  }

  return { files, refused };
}

router.post('/threads/:id/messages', requireSession, async ctx => {
  const thread = await requireOwnThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  if (thread.status !== 'active') {
    sendError(ctx, 409, 'thread_closed', 'The thread is no longer active');

    return;
  }

  if (thread.headless) {
    sendError(ctx, 409, 'thread_headless', 'A headless thread takes no user messages — it talks to its parent only');

    return;
  }

  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  if (body.text !== undefined && body.text !== null && typeof body.text !== 'string') {
    sendError(ctx, 400, 'bad_request', 'text must be a string');

    return;
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';

  if (text.length > MESSAGE_TEXT_MAX_CHARS) {
    sendError(ctx, 400, 'bad_request', `text must be at most ${MESSAGE_TEXT_MAX_CHARS} characters`);

    return;
  }

  const rawFileIds = body.fileIds ?? [];

  if (!Array.isArray(rawFileIds) || rawFileIds.some(fileId => typeof fileId !== 'string' || !fileId.trim())) {
    sendError(ctx, 400, 'bad_request', 'fileIds must be an array of file ids');

    return;
  }

  const fileIds = [...new Set((rawFileIds as string[]).map(fileId => fileId.trim()))];

  if (fileIds.length > MESSAGE_FILES_MAX) {
    sendError(ctx, 400, 'bad_request', `A message carries at most ${MESSAGE_FILES_MAX} files`);

    return;
  }

  if (!text && fileIds.length === 0) {
    sendError(ctx, 400, 'bad_request', 'A message needs text or files');

    return;
  }

  const { files, refused } = await messageFiles(thread.workspaceId, fileIds);

  if (refused.length > 0) {
    ctx.status = 400;
    ctx.body = prepareObject({
      error: { code: 'file_not_accepted', message: refused.length === 1 ? '1 file was not accepted' : `${refused.length} files were not accepted`, fileIds: refused },
    } satisfies ApiErrorBody);

    return;
  }

  // The form a channel writes (Telegram, CCR): the text — null for a
  // message of files alone — and, with files, their blocks and their facts.
  // The user's draft of the thread clears in the same transaction (the
  // message sent is the draft spent — src/drafts): a save of the old text
  // still on its way from another device lands on a stale revision.
  const userId = ctx.state.userId as string;
  const identity = await requestIdentity(ctx);
  const { result, draftRevision } = await logTransaction(async tx => {
    // The thread may have ended since it was read above: under the log lock
    // its terminal is either written already — and the message is refused,
    // not left in a thread nobody reads — or comes after this message.
    const current = await tx.thread.findUnique({ where: { id: thread.id }, select: { status: true } });

    if (current?.status !== 'active') {
      return { result: { written: false as const, reason: 'already_terminal' as const }, draftRevision: null };
    }

    const appended = await appendEventIn(tx, {
      type: 'user.message',
      actor: 'user',
      workspaceId: thread.workspaceId,
      threadId: thread.id,
      payload: {
        text: text || null,
        ...(files.length ? { blocks: files.map(fileContentBlock), files: files.map(messageFile) } : {}),
        identity,
        source: 'web',
      },
    });

    return { result: appended, draftRevision: appended.written ? await clearDraftIn(tx, userId, thread.id) : null };
  });

  if (!result.written) {
    sendError(ctx, 409, 'thread_closed', 'The thread is no longer active');

    return;
  }

  notifyAppended(result.event.seq);

  if (draftRevision !== null) {
    signalDraft({ userId, workspaceId: thread.workspaceId, threadId: thread.id, revision: draftRevision });
  }

  const response: PostThreadMessageResponse = { event: result.event };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// The user's draft of a thread's message (src/drafts; contract: DraftView):
// read on opening the thread and on every return to it, written with the
// revision the content is based on — a stale base is a 409 draft_conflict
// carrying the current draft, never a silent overwrite. A thread of another
// workspace is the same 404 as everywhere; a closed thread keeps its draft.

const DRAFT_FILES_MAX = MESSAGE_FILES_MAX;

function draftView(record: DraftRecord): DraftView {
  return {
    threadId: record.threadId,
    text: record.text,
    files: record.files.map(file => ({ fileId: file.id, name: file.originalFilename, contentType: file.contentType, sizeBytes: file.sizeBytes, width: file.width, height: file.height })),
    revision: record.revision,
    updatedAt: record.updatedAt,
  };
}

router.get('/threads/:id/draft', requireSession, async ctx => {
  const thread = await requireOwnThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const draft = await readDraft(ctx.state.userId as string, thread.id, thread.workspaceId);
  const response: DraftResponse = { draft: draft ? draftView(draft) : null };

  ctx.body = prepareObject(response);
});

router.put('/threads/:id/draft', requireSession, async ctx => {
  const thread = await requireOwnThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  if (typeof body.text !== 'string') {
    sendError(ctx, 400, 'bad_request', 'text must be a string');

    return;
  }

  if (body.text.length > MESSAGE_TEXT_MAX_CHARS) {
    sendError(ctx, 400, 'bad_request', `text must be at most ${MESSAGE_TEXT_MAX_CHARS} characters`);

    return;
  }

  const rawFileIds = body.fileIds ?? [];

  if (!Array.isArray(rawFileIds) || rawFileIds.some(fileId => typeof fileId !== 'string' || !fileId.trim())) {
    sendError(ctx, 400, 'bad_request', 'fileIds must be an array of file ids');

    return;
  }

  const fileIds = [...new Set((rawFileIds as string[]).map(fileId => fileId.trim()))];

  if (fileIds.length > DRAFT_FILES_MAX) {
    sendError(ctx, 400, 'bad_request', `A draft carries at most ${DRAFT_FILES_MAX} files`);

    return;
  }

  if (typeof body.baseRevision !== 'number' || !Number.isInteger(body.baseRevision) || body.baseRevision < 0) {
    sendError(ctx, 400, 'bad_request', 'baseRevision must be a non-negative integer');

    return;
  }

  const { refused } = await messageFiles(thread.workspaceId, fileIds);

  if (refused.length > 0) {
    ctx.status = 400;
    ctx.body = prepareObject({
      error: { code: 'file_not_accepted', message: refused.length === 1 ? '1 file was not accepted' : `${refused.length} files were not accepted`, fileIds: refused },
    } satisfies ApiErrorBody);

    return;
  }

  const session = ctx.state.session as SessionModel;
  const outcome = await writeDraft({ userId: ctx.state.userId as string, threadId: thread.id, text: body.text, fileIds, baseRevision: body.baseRevision, sessionId: session.id }, thread.workspaceId);

  if (!outcome.ok) {
    ctx.status = 409;
    ctx.body = prepareObject({
      error: { code: 'draft_conflict', message: 'The draft was changed elsewhere', draft: outcome.current ? draftView(outcome.current) : null },
    } satisfies DraftConflictErrorBody);

    return;
  }

  const response: DraftResponse = { draft: draftView(outcome.draft) };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// The thread commands of the console: a soft stop of the turn in flight
// (thread.interrupt — the run stays and waits for the next message) and a
// cancel (thread.cancel → the router aborts the run and writes
// thread.cancelled). Both are one-hop-down commands authored at the parent,
// exactly as the coordinator and the CCR adapter write them; the operator's
// identity rides in the payload. The main thread takes neither: it is
// eternal and nothing addresses it from above.

const CANCEL_REASON_MAX_CHARS = 1_000;

// The active child thread a command may address, or the refusal.
async function requireCommandableThread(ctx: Context, id: string): Promise<(Thread & { parentId: string }) | null> {
  const thread = await requireOwnThread(ctx, id);

  if (!thread) {
    return null;
  }

  if (thread.status !== 'active') {
    sendError(ctx, 409, 'thread_closed', 'The thread is no longer active');

    return null;
  }

  if (!thread.parentId) {
    sendError(ctx, 409, 'thread_main', 'The main thread is eternal — it takes no stop or cancel');

    return null;
  }

  return thread as Thread & { parentId: string };
}

router.post('/threads/:id/interrupt', requireSession, async ctx => {
  const thread = await requireCommandableThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const result = await appendEvent({
    type: THREAD_INTERRUPT,
    actor: 'user',
    workspaceId: thread.workspaceId,
    threadId: thread.parentId,
    targetThreadId: thread.id,
    payload: { reason: 'interrupted_by_user', identity: await requestIdentity(ctx), source: 'web' },
  });

  if (!result.written) {
    sendError(ctx, 409, 'thread_closed', 'The thread is no longer active');

    return;
  }

  const response: ThreadCommandResponse = { event: result.event };

  ctx.body = prepareObject(response);
});

router.post('/threads/:id/cancel', requireSession, async ctx => {
  const thread = await requireCommandableThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'cancelled by the operator';

  if (reason.length > CANCEL_REASON_MAX_CHARS) {
    sendError(ctx, 400, 'bad_request', `reason must be at most ${CANCEL_REASON_MAX_CHARS} characters`);

    return;
  }

  const result = await appendEvent({
    type: THREAD_CANCEL,
    actor: 'user',
    workspaceId: thread.workspaceId,
    threadId: thread.parentId,
    targetThreadId: thread.id,
    payload: { reason, identity: await requestIdentity(ctx), source: 'web' },
  });

  if (!result.written) {
    sendError(ctx, 409, 'thread_closed', 'The thread is no longer active');

    return;
  }

  const response: ThreadCommandResponse = { event: result.event };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// finish — the thread is asked to wrap up: an agent's run turns it into
// the request to write its report and end the thread itself; a remote
// thread's engine (src/remote/engine.ts) asks the session for a closing
// summary that completes the thread. Any active child thread takes it.
// The commands of a remote thread alone (409 thread_not_remote): pause —
// the thread sleeps now; decide — the operator's decision on an open
// question of the agent (agent.ask). All authored like interrupt and
// cancel: at the parent, one hop down, the operator's identity in the
// payload.

async function requireRemoteThread(ctx: Context, id: string): Promise<(Thread & { parentId: string }) | null> {
  const thread = await requireCommandableThread(ctx, id);

  if (!thread) {
    return null;
  }

  if (!thread.remote) {
    sendError(ctx, 409, 'thread_not_remote', 'Only a remote agent’s thread takes this command');

    return null;
  }

  return thread;
}

async function writeRemoteCommand(ctx: Context, thread: Thread & { parentId: string }, type: string, payload: Record<string, unknown>): Promise<void> {
  const result = await appendEvent({
    type,
    actor: 'user',
    workspaceId: thread.workspaceId,
    threadId: thread.parentId,
    targetThreadId: thread.id,
    payload: { ...payload, identity: await requestIdentity(ctx), source: 'web' },
  });

  if (!result.written) {
    sendError(ctx, 409, 'thread_closed', 'The thread is no longer active');

    return;
  }

  const response: ThreadCommandResponse = { event: result.event };

  ctx.body = prepareObject(response);
}

router.post('/threads/:id/finish', requireSession, async ctx => {
  const thread = await requireCommandableThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  await writeRemoteCommand(ctx, thread, THREAD_FINISH, { reason: 'finished_by_user' });
});

router.post('/threads/:id/pause', requireSession, async ctx => {
  const thread = await requireRemoteThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  await writeRemoteCommand(ctx, thread, THREAD_PAUSE, {});
});

// The open question with this askId: the newest agent.ask of the thread
// naming it, unless an agent.ask.resolved for it came after; null when
// there is none open.
async function findOpenAsk(threadId: string, askId: string): Promise<{ kind: string; options: string[] } | null> {
  const rows = await prisma.event.findMany({
    where: { threadId, type: { in: [AGENT_ASK, AGENT_ASK_RESOLVED] }, payload: { path: ['askId'], equals: askId } },
    orderBy: { seq: 'desc' },
    take: 1,
  });
  const newest = rows[0];

  if (!newest || newest.type !== AGENT_ASK) {
    return null;
  }

  const payload = newest.payload as { kind?: unknown; options?: unknown };

  return {
    kind: typeof payload.kind === 'string' ? payload.kind : 'other',
    options: Array.isArray(payload.options) ? payload.options.filter((option): option is string => typeof option === 'string') : [],
  };
}

router.post('/threads/:id/decide', requireSession, async ctx => {
  const thread = await requireRemoteThread(ctx, ctx.params.id);

  if (!thread) {
    return;
  }

  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  const askId = typeof body.askId === 'string' ? body.askId.trim() : '';
  const decision = typeof body.decision === 'string' ? body.decision.trim() : '';

  if (!askId || !decision) {
    sendError(ctx, 400, 'bad_request', 'askId and decision are required');

    return;
  }

  const ask = await findOpenAsk(thread.id, askId);

  if (!ask) {
    sendError(ctx, 409, 'ask_not_open', 'The question is not open');

    return;
  }

  if (ask.kind === 'credential') {
    sendError(ctx, 400, 'decision_by_link_only', 'A sign-in is completed by its link, not by a decision');

    return;
  }

  if (!ask.options.includes(decision)) {
    sendError(ctx, 400, 'bad_request', `decision must be one of: ${ask.options.join(', ')}`);

    return;
  }

  await writeRemoteCommand(ctx, thread, THREAD_DECIDE, { askId, decision });
});

// --------------------------------------------------------------------------
// Stored files of the workspace (the attachments of messages), by id, under
// the session: the same ownership rule as the model-facing lookup — a
// foreign file and a missing one answer the same 404. Stored files are
// immutable, so the browser may cache them privately.

router.get('/files/:fileId', requireSession, async ctx => {
  const fileId = ctx.params.fileId as string;
  let file: FileRef;

  try {
    file = await getWorkspaceFile(ctx.state.workspaceId as string, fileId);
  } catch (error) {
    // Only the lookup's own refusal is a 404; a store that failed to answer
    // (the connection lost, the pool's timeout) is the middleware's 500,
    // which the client may retry.
    if (!(error instanceof FileNotFoundError)) {
      throw error;
    }

    sendError(ctx, 404, 'not_found', 'No such file');

    return;
  }

  // The content first: a store that refuses (a transient failure, a row
  // pointing nowhere) ends in the middleware's 500, which must carry
  // nothing of the headers below — not the hour, not the filename.
  const content = Readable.fromWeb(await openFileContent(fileId));
  const contentType = file.contentType ?? 'application/octet-stream';

  ctx.type = contentType;
  ctx.set('x-content-type-options', 'nosniff');
  ctx.set('cache-control', 'private, max-age=3600');
  ctx.set(
    'content-disposition',
    contentDisposition(file.originalFilename ?? fileId, {
      // A stored HTML/SVG/XML/script file rendered inline would run in the
      // session's origin (an agent saved it, an MCP server produced it):
      // active types are always a download, whatever the query says.
      attachment: queryValue(ctx.query.download) === '1' || isActiveContentType(contentType),
    }),
  );

  if (file.sizeBytes !== null) {
    ctx.length = file.sizeBytes;
  }

  ctx.body = content;
});

// The facts of a stored file (name, type, size, the image's dimensions) for
// an attachment recorded by fileId alone: the same ownership rule and the
// same hour of private caching as the bytes — the row is as immutable as
// the content.
router.get('/files/:fileId/meta', requireSession, async ctx => {
  const fileId = ctx.params.fileId as string;
  let file: FileRef;

  try {
    file = await getWorkspaceFile(ctx.state.workspaceId as string, fileId);
  } catch (error) {
    // Only the lookup's own refusal is a 404; a store that failed to answer
    // (the connection lost, the pool's timeout) is the middleware's 500,
    // which the client may retry.
    if (!(error instanceof FileNotFoundError)) {
      throw error;
    }

    sendError(ctx, 404, 'not_found', 'No such file');

    return;
  }

  const response: FileMetaResponse = {
    file: { fileId: file.id, name: file.originalFilename, contentType: file.contentType, sizeBytes: file.sizeBytes, width: file.width, height: file.height },
  };

  ctx.set('cache-control', 'private, max-age=3600');
  ctx.body = prepareObject(response);
});

// An attachment of the composer: POST /api/files stores the request body —
// the bytes of one file — as a stored file of the workspace (scope web,
// the session's workspace), streamed into storage (ingestFile), never held
// in memory. The name rides in X-Balabash-Filename (percent-encoded UTF-8:
// a header is ASCII), the type in Content-Type (none or a generic one — the
// name's extension). The length must be declared — the storage takes the
// object at that length (411 without one) — and is held to UPLOAD_MAX_BYTES
// before a byte is read and while reading (413). The row is written only
// once the bytes are stored, so there is no "pending" file: the answer
// (201, the file's facts) means uploaded; a client that leaves midway has
// cancelled — nothing is stored, nobody is answered. Nothing is ever
// deleted from storage: a file removed from a draft stays, unreferenced.
const UPLOAD_NAME_MAX = 255;
const GENERIC_CONTENT_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

router.post('/files', requireSession, async ctx => {
  const declared = declaredLength(ctx.get('content-length'));

  if (declared === null || Number.isNaN(declared)) {
    sendError(ctx, 411, 'length_required', 'The upload must declare its Content-Length');

    return;
  }

  if (declared > UPLOAD_MAX_BYTES) {
    sendError(ctx, 413, 'too_large', 'The file is larger than 2 GB');

    return;
  }

  let name: string;

  try {
    name = decodeURIComponent(ctx.get('x-balabash-filename')).split(/[/\\]/).pop()?.trim() ?? '';
  } catch {
    name = '';
  }

  if (!name || name.length > UPLOAD_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) {
    sendError(ctx, 400, 'bad_request', `X-Balabash-Filename must name the file (percent-encoded, at most ${UPLOAD_NAME_MAX} characters)`);

    return;
  }

  const declaredType = (ctx.get('content-type').split(';')[0] ?? '').trim().toLowerCase();
  const contentType = GENERIC_CONTENT_TYPES.has(declaredType) ? guessContentType(name) : declaredType;
  let file: FileRef;

  try {
    file = await ingestFile({
      body: limitedBody(ctx.req, declared) as StorageBody,
      workspaceId: ctx.state.workspaceId as string,
      originalFilename: name,
      contentType,
      sizeBytes: declared,
      scope: 'web',
    });
  } catch (error) {
    if (!sendUploadRefusal(ctx, error)) {
      throw error;
    }

    return;
  }

  const response: UploadFileResponse = {
    file: { fileId: file.id, name: file.originalFilename, contentType: file.contentType, sizeBytes: file.sizeBytes, width: file.width, height: file.height },
  };

  ctx.status = 201;
  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// Apps platform: publication management (step 4). The session is the only
// authorization; a rejected call (bad path/slug, broken manifest, taken
// slug) is an AppManagementError → 400 with the reason. This is the owner
// edge — the public edge on the apps domain never shows these details.

router.get('/apps', requireSession, async ctx => {
  const response: AppsResponse = { apps: await listApps(ctx.state.workspaceId as string), publicAppsBase: publicAppsBase() };

  ctx.body = prepareObject(response);
});

async function handleManagementCall(ctx: Context, call: () => Promise<PublicationResponse>): Promise<void> {
  try {
    const response = await call();

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof AppManagementError) {
      sendError(ctx, 400, 'bad_request', error.message);

      return;
    }

    throw error;
  }
}

router.post('/apps/publish', requireSession, async ctx => {
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  await handleManagementCall(ctx, () => publishApp(ctx.state.workspaceId as string, body.path, body.slug));
});

router.post('/apps/unpublish', requireSession, async ctx => {
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  await handleManagementCall(ctx, () => unpublishApp(ctx.state.workspaceId as string, body.path, body.slug));
});

// --------------------------------------------------------------------------
// The project registry (stage 6b): the operator's changes from the console,
// the same implementation the projects_* tools use (src/projects/mutations.ts)
// — the registry row and its project.* event commit together, authored by
// the operator (actor user, no thread). A refusal is a ProjectError whose
// code is the status: 400 the input, 404 a foreign or missing project (one
// answer, no existence oracle), 409 a taken title, slug or folder path.

const PROJECT_ERROR_STATUS: Record<ProjectError['code'], number> = { bad_request: 400, not_found: 404, conflict: 409 };

async function handleProjectCall(ctx: Context, call: () => Promise<ProjectResponse>): Promise<void> {
  try {
    ctx.body = prepareObject(await call());
  } catch (error) {
    if (error instanceof ProjectError) {
      sendError(ctx, PROJECT_ERROR_STATUS[error.code], error.code, error.message);

      return;
    }

    throw error;
  }
}

router.post('/projects', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  await handleProjectCall(ctx, async () => {
    const { project, adopted } = await createProject(workspaceId, parseProjectInput(body), { kind: 'user', workspaceId });
    const response: CreateProjectResponse = { project: projectView(project), adopted };

    return response;
  });
});

router.patch('/projects/:id', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  await handleProjectCall(ctx, async () => {
    const { project } = await updateProject(workspaceId, ctx.params.id as string, parseProjectPatch(body), { kind: 'user', workspaceId });

    return { project: projectView(project) };
  });
});

router.post('/projects/:id/archive', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;

  await handleProjectCall(ctx, async () => {
    const { project } = await archiveProject(workspaceId, ctx.params.id as string, { kind: 'user', workspaceId });

    return { project: projectView(project) };
  });
});

router.post('/projects/:id/unarchive', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;

  await handleProjectCall(ctx, async () => {
    const { project } = await unarchiveProject(workspaceId, ctx.params.id as string, { kind: 'user', workspaceId });

    return { project: projectView(project) };
  });
});

// --------------------------------------------------------------------------
// The Schedule screen reads the journal and operates the shared task registry.

const SLUG_MAX = 64;
const SCHEDULE_RUNS_PAGE_DEFAULT = 50;
const SCHEDULE_RUNS_PAGE_MAX = 200;

function parseRunsLimit(value: string | undefined): number | null {
  if (value === undefined) {
    return SCHEDULE_RUNS_PAGE_DEFAULT;
  }

  if (!/^\d+$/.test(value)) {
    return null;
  }

  const limit = Number(value);

  return limit >= 1 && limit <= SCHEDULE_RUNS_PAGE_MAX ? limit : null;
}

router.get('/schedule/runs', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const slug = queryValue(ctx.query.slug);
  const before = queryValue(ctx.query.before);
  const limit = parseRunsLimit(queryValue(ctx.query.limit));

  if (limit === null) {
    sendError(ctx, 400, 'bad_request', `limit must be an integer between 1 and ${SCHEDULE_RUNS_PAGE_MAX}`);

    return;
  }

  if ((slug !== undefined && slug.length > SLUG_MAX) || (before !== undefined && before.length > THREAD_FILTER_MAX)) {
    sendError(ctx, 400, 'bad_request', `slug must be at most ${SLUG_MAX} and before at most ${THREAD_FILTER_MAX} characters`);

    return;
  }

  const position = before === undefined ? null : await findRunPosition(workspaceId, before);
  const page = before !== undefined && !position
    ? { runs: [], next: null }
    : await listRuns(workspaceId, { slug, limit, before: position ?? undefined });
  const response: ScheduleRunsResponse = { runs: page.runs, nextCursor: page.next?.id ?? null };

  ctx.body = prepareObject(response);
});

router.get('/schedule/runs/latest', requireSession, async ctx => {
  const response: LatestScheduleRunsResponse = { runs: await latestRuns(ctx.state.workspaceId as string) };

  ctx.body = prepareObject(response);
});

router.get('/schedule/runs/:id', requireSession, async ctx => {
  const run = await getRun(ctx.state.workspaceId as string, ctx.params.id as string);

  if (!run) {
    sendError(ctx, 404, 'not_found', 'No such run');

    return;
  }

  const response: ScheduleRunResponse = { run };

  ctx.body = prepareObject(response);
});

const SCHEDULE_ERROR_STATUS: Record<ScheduleError['code'], number> = { bad_request: 400, conflict: 409, not_found: 404, replaced: 409, no_main_thread: 409 };

// not_found and bad_request are the API's common codes; the rest name the
// task (task_conflict, task_replaced, task_no_main_thread).
function sendScheduleError(ctx: Context, error: ScheduleError): void {
  const common = error.code === 'not_found' || error.code === 'bad_request';

  sendError(ctx, SCHEDULE_ERROR_STATUS[error.code], common ? error.code : `task_${error.code}`, error.code === 'not_found' ? 'No such task' : error.message);
}

// A task registered by the operator: the input by the rules of the
// schedule_create_task capability (one parser — src/schedule/input.ts), the row and its
// schedule.task.created in one transaction, authored by the operator
// (createdBy "operator"). The answer carries the created row.
router.post('/schedule/tasks', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  try {
    const task = await createTask(workspaceId, parseTaskInput(body), { kind: 'user', workspaceId });
    const response: CreateTaskResponse = { task: taskView(task, new Date()) };

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ScheduleError) {
      sendScheduleError(ctx, error);

      return;
    }

    throw error;
  }
});

// The row a command of the console means (contract: TaskCommandRequest):
// absent — whatever row holds the slug; present — that row, or 409
// task_replaced. Anything but a string is a 400.
function parseTaskId(ctx: Context, raw: unknown): string | undefined | null {
  if (raw === undefined) {
    return undefined;
  }

  if (typeof raw === 'string' && raw.length > 0) {
    return raw;
  }

  sendError(ctx, 400, 'bad_request', 'taskId must be a non-empty string');

  return null;
}

router.post('/schedule/tasks/:slug/run', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  const taskId = parseTaskId(ctx, body.taskId);

  if (taskId === null) {
    return;
  }

  try {
    const outcome = await runTask(workspaceId, ctx.params.slug as string, taskId);
    const response: RunTaskResponse = outcome.kind === 'fired' ? { outcome: 'fired', runId: outcome.runId } : { outcome: 'already_running', runId: null };

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ScheduleError) {
      sendScheduleError(ctx, error);

      return;
    }

    throw error;
  }
});

router.delete('/schedule/tasks/:slug', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const taskId = parseTaskId(ctx, queryValue(ctx.query.taskId));

  if (taskId === null) {
    return;
  }

  try {
    const task = await deleteTask(workspaceId, ctx.params.slug as string, { kind: 'user', workspaceId }, taskId);

    if (!task) {
      sendError(ctx, 404, 'not_found', 'No such task');

      return;
    }

    const response: DeleteTaskResponse = { task: taskView(task, new Date()) };

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ScheduleError) {
      sendScheduleError(ctx, error);

      return;
    }

    throw error;
  }
});

// --------------------------------------------------------------------------
// The connections (the Connections screen): the operator's commands over
// the accounts of external services, the same implementation the auth
// agent's tools use (src/capabilities/connections/index.ts) — a rename, a
// disconnect, a sign-in link for an existing account (re-authorization)
// and for a new one (the catalog's "Connect"). The rows and the catalog
// are the snapshot's. A row is addressed by its id; another workspace's
// row and a missing one are one 404; a command names the row it read to
// the module (expectId; the reconnect is by the row itself), so an
// address that belongs to another row by then — the account disconnected
// and connected again under the same address between the screen and the
// command — is a 409 and the newcomer is not touched (the module's lock
// per (workspace, server) holds the checks at the write). The lifecycle events keep their
// addressee — the thread that drives the account (the auth agent's; the
// main thread when the console issued the link): a rename and a
// disconnect journal to the row's thread, a link from the console binds
// the row to the main thread, so the flow's completion reaches the
// secretary, who tells the user. A refusal is a ConnectionError whose
// code maps to a status.

const CONNECTION_ERROR_STATUS: Record<ConnectionError['code'], number> = { bad_request: 400, not_found: 404, conflict: 409, replaced: 409 };
const CONNECTION_NAME_MAX = 200;

function sendConnectionError(ctx: Context, error: ConnectionError): void {
  sendError(ctx, CONNECTION_ERROR_STATUS[error.code], error.code, error.message);
}

async function requireOwnConnection(ctx: Context, id: string) {
  const row = await getWorkspaceConnection(ctx.state.workspaceId as string, id);

  if (!row) {
    sendError(ctx, 404, 'not_found', 'No such connection');
  }

  return row;
}

// A link from the console is addressed to the main thread; a workspace
// without one cannot be told the outcome — the link is not issued.
async function requireMainThreadId(ctx: Context): Promise<string | null> {
  const main = await getMainThread(ctx.state.workspaceId as string);

  if (!main) {
    sendError(ctx, 409, 'no_main_thread', 'workspace has no main thread to address the sign-in to');

    return null;
  }

  return main.id;
}

// A name of the body, or null after a 400: a string within the limit; the
// emptiness rule is the command's (its 400 names it).
function parseName(ctx: Context, raw: unknown, required: boolean): string | null | undefined {
  if (raw === undefined && !required) {
    return undefined;
  }

  if (typeof raw !== 'string' || raw.length > CONNECTION_NAME_MAX) {
    sendError(ctx, 400, 'bad_request', `name must be a string of at most ${CONNECTION_NAME_MAX} characters`);

    return null;
  }

  return raw;
}

router.patch('/connections/:id', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  const name = parseName(ctx, body.name, true);

  if (name === null || name === undefined) {
    return;
  }

  const row = await requireOwnConnection(ctx, ctx.params.id as string);

  if (!row) {
    return;
  }

  try {
    const { connection } = await renameConnection(workspaceId, row.server, row.accountKey, name, undefined, row.id);
    const response: ConnectionResponse = { connection: connectionView(connection) };

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ConnectionError) {
      sendConnectionError(ctx, error);

      return;
    }

    throw error;
  }
});

router.delete('/connections/:id', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const row = await requireOwnConnection(ctx, ctx.params.id as string);

  if (!row) {
    return;
  }

  try {
    await disconnectConnection(workspaceId, row.server, row.accountKey, undefined, row.id);

    const response: ConnectionResponse = { connection: connectionView(row) };

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ConnectionError) {
      sendConnectionError(ctx, error);

      return;
    }

    throw error;
  }
});

router.post('/connections/:id/reconnect', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const row = await requireOwnConnection(ctx, ctx.params.id as string);

  if (!row) {
    return;
  }

  const mainThreadId = await requireMainThreadId(ctx);

  if (!mainThreadId) {
    return;
  }

  try {
    const response: ConnectLinkResponse = await reconnectConnection(workspaceId, mainThreadId, row.id);

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ConnectionError) {
      sendConnectionError(ctx, error);

      return;
    }

    throw error;
  }
});

router.post('/connections', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  if (typeof body.server !== 'string' || !body.server) {
    sendError(ctx, 400, 'bad_request', 'server must be a non-empty string');

    return;
  }

  const name = parseName(ctx, body.name, false);

  if (name === null) {
    return;
  }

  const mainThreadId = await requireMainThreadId(ctx);

  if (!mainThreadId) {
    return;
  }

  try {
    const response: ConnectLinkResponse = await startConnection(workspaceId, mainThreadId, body.server, name ?? null);

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof ConnectionError) {
      sendConnectionError(ctx, error);

      return;
    }

    throw error;
  }
});

// --------------------------------------------------------------------------
// The linked browsers (the Connections screen): the browsers users linked
// through the extension (src/browser-link). The user is the session's, the
// workspace the request's; a browser is changed by its owner only — to
// anyone else it does not exist. Every change reaches the open consoles as
// the `browsers` frame of the event stream.

const BROWSER_ERROR_STATUS: Record<BrowserError['code'], number> = { not_found: 404, name_taken: 409, invalid_name: 400 };

async function browserView(browser: BrowserRecord, enabledHere: boolean): Promise<BrowserView> {
  return {
    id: browser.id,
    name: browser.name,
    online: isBrowserConnected(browser.id),
    lastSeenAt: browser.lastSeenAt,
    extensionVersion: browser.extensionVersion,
    outdated: await isBrowserOutdated(browser),
    enabledHere,
  };
}

// Runs a command over a browser of the session's user and answers the
// browser as the list has it; a refusal of the store becomes its status.
async function browserCommand(ctx: Context, command: () => Promise<BrowserRecord>, enabledHere: (browser: BrowserRecord) => Promise<boolean> | boolean): Promise<void> {
  try {
    const browser = await command();
    const response: BrowserResponse = { browser: await browserView(browser, await enabledHere(browser)) };

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof BrowserError) {
      sendError(ctx, BROWSER_ERROR_STATUS[error.code], error.code, error.message);

      return;
    }

    throw error;
  }
}

async function isEnabledHere(ctx: Context, browser: BrowserRecord): Promise<boolean> {
  const listing = await listBrowsers(ctx.state.userId as string, ctx.state.workspaceId as string);

  return listing.own.some(own => own.id === browser.id && own.enabledHere);
}

router.get('/browsers', requireSession, async ctx => {
  const listing = await listBrowsers(ctx.state.userId as string, ctx.state.workspaceId as string);
  const version = await extensionVersion();
  const response: BrowsersResponse = {
    browsers: await Promise.all(listing.own.map(browser => browserView(browser, browser.enabledHere))),
    others: listing.others.map(browser => ({
      id: browser.id,
      name: browser.name,
      ownerName: browser.ownerName,
      online: isBrowserConnected(browser.id),
      lastSeenAt: browser.lastSeenAt,
    })),
    extension: { id: EXTENSION_ID, version, size: version ? ((await stat(EXTENSION_ARCHIVE).catch(() => null))?.size ?? null) : null },
  };

  ctx.body = prepareObject(response);
});

// The archive of the extension this installation builds: one folder to
// unpack and load into Chrome.
router.get('/browsers/extension.zip', requireSessionOrPrimary, async ctx => {
  const version = await extensionVersion();
  const stats = version ? await stat(EXTENSION_ARCHIVE).catch(() => null) : null;

  if (!stats) {
    sendError(ctx, 404, 'not_built', 'This installation has not built the extension');

    return;
  }

  ctx.type = 'application/zip';
  ctx.length = stats.size;
  ctx.attachment(`balabash-agent-${version}.zip`);
  ctx.body = createReadStream(EXTENSION_ARCHIVE);
});

router.post('/browsers/pairings', requireSession, async ctx => {
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  try {
    const response: BrowserPairingResponse = await requestBrowserPairing(ctx.state.userId as string, ctx.state.workspaceId as string, body.name);

    ctx.body = prepareObject(response);
  } catch (error) {
    if (error instanceof BrowserError) {
      sendError(ctx, BROWSER_ERROR_STATUS[error.code], error.code, error.message);

      return;
    }

    throw error;
  }
});

router.patch('/browsers/:id', requireSession, async ctx => {
  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }

  await browserCommand(ctx, () => renameUserBrowser(ctx.state.userId as string, ctx.params.id as string, body.name), browser => isEnabledHere(ctx, browser));
});

router.put('/browsers/:id/workspace', requireSession, async ctx => {
  await browserCommand(ctx, () => enableUserBrowser(ctx.state.userId as string, ctx.params.id as string, ctx.state.workspaceId as string), () => true);
});

router.delete('/browsers/:id/workspace', requireSession, async ctx => {
  await browserCommand(ctx, () => disableUserBrowser(ctx.state.userId as string, ctx.params.id as string, ctx.state.workspaceId as string), () => false);
});

router.delete('/browsers/:id', requireSession, async ctx => {
  await browserCommand(ctx, () => disconnectUserBrowser(ctx.state.userId as string, ctx.params.id as string), () => false);
});

// --------------------------------------------------------------------------
// Connections displays the latest state from each installation service.
// The console opens the same credential form as the auth agent. Read-only
// claude.ai connectors also show the expiry of the operator's CLI token.

function installationServiceView(target: SecretService): InstallationServiceView {
  const state = target.connected ? 'connected' : target.error ? 'failed' : 'missing';

  return { name: target.name, description: target.description, secretNames: target.secretNames, state, error: state === 'failed' ? target.error : null };
}

router.get('/installation-services', requireSession, async ctx => {
  await refreshSecretServices();

  const response: InstallationServicesResponse = { services: listSecretServices().map(installationServiceView), connectors: await connectorStatuses() };

  ctx.body = prepareObject(response);
});

router.post('/installation-services/:name/secret-request', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const { name } = ctx.params;

  if (!isExternalSecretServer(name)) {
    sendError(ctx, 404, 'not_found', 'No such installation service');

    return;
  }

  const mainThreadId = await requireMainThreadId(ctx);

  if (!mainThreadId) {
    return;
  }

  const { id } = await openExternalServerCredentialsRequest(workspaceId, mainThreadId, name);
  const response: InstallationSecretRequestResponse = { requestId: id };

  ctx.body = prepareObject(response);
});

// The installation OAuth client of a per-user service with a manual one
// (gmail, drive): the Connect dialog's "Provide OAuth client" / "Replace
// OAuth client" — the request the secrets form fulfils, as the auth agent's
// connections_request_oauth_client opens it.
router.post('/services/:name/oauth-client-request', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const { name } = ctx.params;
  const server = getAccountService(name);

  if (!server || server.clientRegistration !== 'manual') {
    sendError(ctx, 404, 'not_found', 'No such service with an installation OAuth client');

    return;
  }

  const mainThreadId = await requireMainThreadId(ctx);

  if (!mainThreadId) {
    return;
  }

  const { id } = await openOauthClientRequest(workspaceId, mainThreadId, name);
  const response: OauthClientRequestResponse = { requestId: id };

  ctx.body = prepareObject(response);
});

router.delete('/installation-services/:name/secrets', requireSession, async ctx => {
  const { name } = ctx.params;

  if (!isExternalSecretServer(name)) {
    sendError(ctx, 404, 'not_found', 'No such installation service');

    return;
  }

  const forgotten = await forgetExternalServerSecrets(name);
  const response: ForgetInstallationSecretsResponse = { server: name, forgotten };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// LLM request telemetry (read-only): raw rows for the console's "Main
// thread · tokens per request" (threadId — one thread's window; the rows are
// scoped by the session's workspace, so a thread of another workspace simply has
// none). The api layer
// reads the table directly — llm_requests is deliberately outside the event
// log and has no core facade; this endpoint is its only reader. rawUsage
// stays server-side (bulky and unneeded for the charts).

// The plans' rate limits (contract: LimitsResponse): the newest measurement
// of each account — Claude's taken by a live Claude session, refreshed
// through one when stale and one is alive (src/harness/claude-sdk/
// plan-limits.ts); Codex's taken by a short-lived app-server of the CLI,
// refreshed when stale (src/harness/codex-sdk/plan-limits.ts). The accounts
// are the host's logins — one per process, not a fact of the user or a
// thread. Both reads run at once: a wait for one does not delay the other.
router.get('/limits', requireSession, async ctx => {
  const [claude, codex] = await Promise.all([planLimits.read(), codexPlanLimits.read()]);
  const response: LimitsResponse = { claude, codex };

  ctx.body = prepareObject(response);
});

// The machine, the process and what runs in it (contract: SystemResponse,
// src/api/system.ts): a measurement of the moment — the kernel's counters
// against the sample before, the process's own facts, a size read of the
// database (its failure is the answer "unavailable", not a 500), the
// newest walk of the file area, the restart in the way as this workspace
// may see it. The System screen reads it every 10 s while open; the
// shell's footer and the summaries of Home and Project read it on mount
// and focus, keeping an answer for a minute.
router.get('/system', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const response: SystemResponse = await buildSystem(workspaceId);

  ctx.body = prepareObject(response);
});

// A page of the system's own events for "Show more" (contract:
// SystemLogQuery / SystemLogResponse): the newest `limit` of the kind before
// `before`, and the count of every one the workspace may see — the same
// ownership rule as the snapshot's systemLog (readSystemLogPage).
router.get('/system/log', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const kind = queryValue(ctx.query.kind);

  if (kind !== undefined && kind !== 'restart' && kind !== 'exception') {
    sendError(ctx, 400, 'bad_request', 'kind must be restart or exception');

    return;
  }

  const before = queryValue(ctx.query.before);

  if (before !== undefined && !/^\d+$/.test(before)) {
    sendError(ctx, 400, 'bad_request', 'before must be a seq');

    return;
  }

  const limit = parseLimitParam(queryValue(ctx.query.limit));

  if (limit === null) {
    sendError(ctx, 400, 'bad_request', `limit must be an integer between 1 and ${LIST_LIMIT_MAX}`);

    return;
  }

  const response: SystemLogResponse = await readSystemLogPage(workspaceId, kind, before === undefined ? null : BigInt(before), limit);

  ctx.body = prepareObject(response);
});

router.get('/llm-requests', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;

  const limit = parseLimitParam(queryValue(ctx.query.limit));

  if (limit === null) {
    sendError(ctx, 400, 'bad_request', `limit must be an integer between 1 and ${LIST_LIMIT_MAX}`);

    return;
  }

  const threadId = queryValue(ctx.query.threadId);

  if (threadId !== undefined && threadId.length > THREAD_FILTER_MAX) {
    sendError(ctx, 400, 'bad_request', `threadId must be at most ${THREAD_FILTER_MAX} chars`);

    return;
  }

  // Newest N, then reversed: the client draws oldest-first, left to right.
  const rows = await prisma.llmRequest.findMany({
    where: { workspaceId, ...(threadId !== undefined ? { threadId } : {}) },
    orderBy: { createdAt: 'desc' },
    take: limit,
    omit: { workspaceId: true, rawUsage: true },
  });

  const response: LlmRequestsResponse = { requests: rows.reverse() };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// The workspace file area (read-only): the user's window into
// data/workspace/<workspaceId>/files, scoped by the session's workspaceId. The path
// boundary is the file-area core's sanitizeRelPath — a rejected path is a
// 400, a missing one a 404. Metadata travels as JSON; raw bytes stream
// separately with an honest content-type.

// undefined = absent/empty (the file-area root); a WorkspacePathError from
// sanitization becomes the 400.
function parseWorkspacePath(ctx: Context): string | null {
  const raw = queryValue(ctx.query.path);

  if (raw === undefined) {
    return '';
  }

  try {
    return sanitizeRelPath(raw);
  } catch (error) {
    sendError(ctx, 400, 'bad_request', error instanceof WorkspacePathError ? error.message : 'Invalid path');

    return null;
  }
}

router.get('/workspace/node', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const relPath = parseWorkspacePath(ctx);

  if (relPath === null) {
    return;
  }

  // A directory answers first (the root always does, even unprovisioned —
  // an empty area, not an error); otherwise the path may name a file.
  const listing = await listDir(workspaceId, relPath);

  if (listing) {
    const response: WorkspaceNodeResponse = {
      kind: 'dir',
      path: relPath,
      directories: listing.directories,
      folders: listing.folders,
      files: listing.files,
    };

    ctx.body = prepareObject(response);

    return;
  }

  const file = await statFile(workspaceId, relPath);

  if (!file) {
    sendError(ctx, 404, 'not_found', 'No such path in the workspace file area');

    return;
  }

  const response: WorkspaceNodeResponse = { kind: 'file', path: relPath, file };

  ctx.body = prepareObject(response);
});

// --------------------------------------------------------------------------
// The root byte surface: GET /files/*path streams one workspace file — the
// raw twin of the /workspace/:path page (same session gate, strictly
// read-only). Inline by default (viewers fetch here), ?download=1 flips to
// attachment. The path lives in the URL — not in a query parameter — so that
// a future index.html-with-assets folder can resolve its relative links by
// the URL alone.

// RFC 6266: an ASCII fallback in filename=, the real name in filename*.
// Content types a browser would execute when rendered inline.
const ACTIVE_CONTENT_TYPES = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/(x-)?javascript|application\/ecmascript)\b/i;

function isActiveContentType(contentType: string): boolean {
  return ACTIVE_CONTENT_TYPES.test(contentType.trim());
}

function contentDisposition(filename: string, { attachment }: { attachment: boolean }): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');

  return `${attachment ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

const filesRouter = new Router();

// Signed download links of the local storage driver (src/files/storage.ts):
// GET /files/dl/:fileId?exp=&sig= streams a stored file WITHOUT a session —
// the link is the credential, exactly like a presigned Spaces URL, and it
// expires with exp. Registered before the workspace byte surface so that
// "dl/…" is never read as a workspace path. Always an attachment under the
// original filename: these links are what channels (Telegram) and agents
// hand out as "the file".
filesRouter.get('/files/dl/:fileId', async ctx => {
  const fileId = ctx.params.fileId as string;
  const valid = verifyDownloadLink({
    secret: config.sessionPepper,
    fileId,
    exp: queryValue(ctx.query.exp),
    sig: queryValue(ctx.query.sig),
  });

  if (!valid) {
    sendError(ctx, 403, 'forbidden', 'The download link is invalid or has expired');

    return;
  }

  let file;

  try {
    file = await getFile(fileId);
  } catch {
    sendError(ctx, 404, 'not_found', 'No such file');

    return;
  }

  ctx.set('content-type', file.contentType ?? 'application/octet-stream');
  ctx.set('content-disposition', contentDisposition(file.originalFilename ?? fileId, { attachment: true }));
  ctx.set('cache-control', 'private, no-store');
  ctx.body = Readable.fromWeb(await openFileContent(fileId));

  if (file.sizeBytes !== null) {
    ctx.length = file.sizeBytes;
  }
});

// A bare /files (and /files/ — the trailing slash is optional) names no file.
filesRouter.get('/files', requireSession, ctx => {
  sendError(ctx, 400, 'bad_request', 'The URL must name a file in the workspace file area');
});

// The path of the byte surface, or null after a 400 was sent. The wildcard
// tail is decoded from the raw URL here: the router's own decoding keeps a
// broken percent-escape silently, we answer 400 instead.
function parseFilesPath(ctx: Context): string | null {
  const rawTail = ctx.path.slice('/files/'.length);
  let decoded: string;

  try {
    decoded = rawTail.split('/').map(decodeURIComponent).join('/');
  } catch {
    sendError(ctx, 400, 'bad_request', 'Malformed percent-encoding in the path');

    return null;
  }

  try {
    return sanitizeRelPath(decoded);
  } catch (error) {
    sendError(ctx, 400, 'bad_request', error instanceof WorkspacePathError ? error.message : 'Invalid path');

    return null;
  }
}

filesRouter.get('/files/*path', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const relPath = parseFilesPath(ctx);

  if (relPath === null) {
    return;
  }

  // statFile answers null for missing paths AND directories — both are 404.
  const file = await statFile(workspaceId, relPath);

  if (!file) {
    sendError(ctx, 404, 'not_found', 'No such file in the workspace file area');

    return;
  }

  // The validator's own stat (bigint — the full precision of the inode's
  // times; the node above carries the listing's milliseconds); a file gone
  // between the two is the same 404.
  const absPath = resolveFilePath(workspaceId, relPath);
  const stats = await stat(absPath, { bigint: true }).catch(() => null);

  if (!stats?.isFile()) {
    sendError(ctx, 404, 'not_found', 'No such file in the workspace file area');

    return;
  }

  // Raw bytes, no JSON envelope: the content-type is the honest guess from
  // the extension (a future <img src> works for free), text declares utf-8.
  const filename = relPath.split('/').pop() as string;
  const attachment = queryValue(ctx.query.download) !== undefined;

  ctx.set('content-type', file.mediaType.startsWith('text/') ? `${file.mediaType}; charset=utf-8` : file.mediaType);
  ctx.set('content-disposition', contentDisposition(filename, { attachment }));
  // The file changes under agents' hands at any moment, so the browser may
  // keep a copy only under revalidation on every use: a weak ETag of the
  // inode (workspaceFileEtag), 304 while it holds.
  ctx.set('cache-control', 'private, no-cache');
  ctx.etag = workspaceFileEtag(stats);
  ctx.status = 200;

  if (ctx.fresh) {
    ctx.status = 304;

    return;
  }

  ctx.body = createReadStream(absPath);
  ctx.length = Number(stats.size);
});

// The one write of the byte surface: PUT /files/*path replaces the whole
// content of an existing Markdown file with the request body — the editor
// of the console (contract.ts, WorkspaceWriteResponse). Markdown is the
// editable kind of the file area (400 for the rest); a missing path or a
// folder is the GET's 404 — the editor edits what is there, it creates
// nothing; a body over the limit the editor shares with the preview is a
// 413, declared or counted (the rest of such a body is drained, so the
// answer reaches the client instead of a reset). If-Match with the ETag of
// the GET is the guard against overwriting what an agent wrote since that
// read: 412 while the tag no longer holds; a request without it replaces
// whatever is there (a script's own choice). The look, the comparison, the
// replacement and the answer run under the file's write lock
// (withFileWriteLock): two writes of this route under one tag end as one
// success and one 412. An agent writing on the host between the look and
// the rename is not held by it — that window stays; the answer's ETag is
// built from the stats of the written inode itself (replaceFileContent), so
// it names the saved bytes even when an agent replaced them right after,
// and the next save under it is refused instead of passing.
const MARKDOWN_MAX_BYTES = 2 * 1024 * 1024;
const MARKDOWN_PATH = /\.(md|markdown)$/i;

// The body up to the limit, or null once it is over (the stream is read to
// its end either way).
async function readBodyUpTo(ctx: Context, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of ctx.req) {
    size += (chunk as Buffer).length;

    if (size <= limit) {
      chunks.push(chunk as Buffer);
    }
  }

  return size > limit ? null : Buffer.concat(chunks);
}

filesRouter.put('/files/*path', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const relPath = parseFilesPath(ctx);

  if (relPath === null) {
    return;
  }

  if (!MARKDOWN_PATH.test(relPath)) {
    sendError(ctx, 400, 'not_editable', 'Only Markdown (.md) files can be edited');

    return;
  }

  const declared = Number(ctx.get('content-length'));
  const content = declared > MARKDOWN_MAX_BYTES ? null : await readBodyUpTo(ctx, MARKDOWN_MAX_BYTES);

  if (content === null) {
    sendError(ctx, 413, 'too_large', `The content is larger than ${MARKDOWN_MAX_BYTES / (1024 * 1024)} MiB`);

    return;
  }

  await withFileWriteLock(workspaceId, relPath, async () => {
    // A symbolic link or a folder outside the area is not a file of the
    // area: the same 404 as a missing path.
    const before = await statWritable(workspaceId, relPath);

    if (!before) {
      sendError(ctx, 404, 'not_found', 'No such file in the workspace file area');

      return;
    }

    const ifMatch = ctx.get('if-match');

    if (ifMatch && ifMatch !== workspaceFileEtag(before)) {
      sendError(ctx, 412, 'precondition_failed', 'The file changed since it was read');

      return;
    }

    const written = await replaceFileContent(workspaceId, relPath, content);
    const response: WorkspaceWriteResponse = { file: await fileNodeOf(workspaceId, relPath, written.stats), etag: workspaceFileEtag(written.validator) };

    ctx.set('etag', response.etag);
    ctx.body = prepareObject(response);
  });
});

// The upload of the file area: POST /files/*path creates the file at the
// path from the request body — the bytes of one file, streamed into a temp
// file of the workspace and linked into place (placeUpload), never held in
// memory. The folder must be there and inside the area (uploadFolder — the
// realpath rule of the editor's write); the file must not: a name already
// taken is a 409 `exists` — the console asks the operator first, so this is
// the guard against a listing out of date — unless the request names the
// answer to a clash: ?conflict=replace (the new bytes take the name; a
// folder or a link under it is not replaced, 409 `not_a_file`) or
// ?conflict=keep (the first free "name (n).ext"). The answer is the node of
// the file as placed — its path is the one to show. The limit is
// UPLOAD_MAX_BYTES, refused by the declared length before a byte is read
// and counted while reading (413 `too_large`); a full volume is a 507
// `no_space`; the client leaving midway is the cancel — the temp file goes,
// nothing is placed, nobody is answered. No event is written: the file area
// is not the log.
const UPLOAD_CONFLICT_MODES: Record<string, UploadMode> = { replace: 'replace', keep: 'keep' };

filesRouter.post('/files/*path', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const relPath = parseFilesPath(ctx);

  if (relPath === null) {
    return;
  }

  const conflict = queryValue(ctx.query.conflict);
  const mode = conflict === undefined ? 'create' : UPLOAD_CONFLICT_MODES[conflict];

  if (!mode) {
    sendError(ctx, 400, 'bad_request', 'conflict must be "replace" or "keep"');

    return;
  }

  const declared = declaredLength(ctx.get('content-length'));

  if (Number.isNaN(declared)) {
    sendError(ctx, 400, 'bad_request', 'Malformed Content-Length');

    return;
  }

  if (declared !== null && declared > UPLOAD_MAX_BYTES) {
    sendError(ctx, 413, 'too_large', 'The file is larger than 2 GB');

    return;
  }

  if (!(await uploadFolder(workspaceId, relPath))) {
    sendError(ctx, 404, 'not_found', 'No such folder in the workspace file area');

    return;
  }

  // The listing the client checked may be out of date: a taken name is
  // refused before the bytes travel (and again at the placement).
  if (mode === 'create' && (await fs.lstat(resolveFilePath(workspaceId, relPath)).catch(() => null))) {
    sendError(ctx, 409, 'exists', 'A file with this name already exists');

    return;
  }

  let temp: string;

  try {
    temp = await receiveUpload(workspaceId, limitedBody(ctx.req, declared ?? UPLOAD_MAX_BYTES));
  } catch (error) {
    if (!sendUploadRefusal(ctx, error)) {
      throw error;
    }

    return;
  }

  try {
    await withFileWriteLock(workspaceId, relPath, async () => {
      const placed = await placeUpload(workspaceId, relPath, temp, mode);

      if (placed.kind === 'exists') {
        sendError(ctx, 409, 'exists', 'A file with this name already exists');

        return;
      }

      if (placed.kind === 'not_a_file') {
        sendError(ctx, 409, 'not_a_file', 'A folder or a link has this name — it is not replaced');

        return;
      }

      const response: WorkspaceUploadResponse = { file: await fileNodeOf(workspaceId, placed.path, placed.stats) };

      ctx.status = 201;
      ctx.body = prepareObject(response);
    });
  } catch (error) {
    if (!sendUploadRefusal(ctx, error)) {
      throw error;
    }
  }
});

// The refusals an upload's body may end in, answered; false for a failure
// of the app (the middleware's 500). The client gone is answered by
// nothing (nobody reads it); a body past the limit is drained, so the 413
// reaches a client still sending instead of a reset.
function sendUploadRefusal(ctx: Context, error: unknown): boolean {
  if (clientLeft(ctx.req)) {
    ctx.status = 499;
    ctx.body = '';

    return true;
  }

  if (error instanceof BodyTooLargeError) {
    ctx.req.resume();
    sendError(ctx, 413, 'too_large', 'The file is larger than 2 GB');

    return true;
  }

  if (isNoSpace(error)) {
    ctx.req.resume();
    sendError(ctx, 507, 'no_space', 'Not enough space on the server');

    return true;
  }

  return false;
}

// The validator of the workspace bytes: the size and the inode's two times
// in nanoseconds. The modification time is what a write moves (sub-second,
// because a Last-Modified date in seconds would miss two writes within one
// second); the change time is what the kernel moves on every write and on
// every restore or copy that keeps the modification time (cp -p, rsync -a,
// tar) — nothing in user space sets it, so content replaced under a kept
// mtime still gets a new tag. What remains is two writes of one length
// within one tick of the file clock; a hash of the content would close
// that at the price of reading every file on every revalidation.
export function workspaceFileEtag(stats: Pick<BigIntStats, 'size' | 'mtimeNs' | 'ctimeNs'>): string {
  return `W/"${stats.size.toString(16)}-${stats.mtimeNs.toString(16)}-${stats.ctimeNs.toString(16)}"`;
}

// The 500 of a route that threw: the headers the route had announced for
// its answer (a cache lifetime, a filename, a validator) are the answer's,
// never the error's — an error is not stored and not downloaded.
function sendInternalError(ctx: Context): void {
  for (const name of ['content-disposition', 'etag', 'last-modified']) {
    ctx.remove(name);
  }

  ctx.set('cache-control', 'no-store');
  sendError(ctx, 500, 'internal_error', 'Internal error');
}

// The cross-site guard of every mutation under the session (src/api/origin.ts):
// a page of another origin holding the browser's cookie is refused before any
// route runs. True for the error reply already sent.
function refuseCrossSite(ctx: Context): boolean {
  const verdict = checkMutationOrigin({
    method: ctx.method,
    protocol: ctx.protocol,
    host: ctx.host,
    secFetchSite: ctx.get('sec-fetch-site') || undefined,
    origin: ctx.get('origin') || undefined,
  });

  if (verdict === 'ok') {
    return false;
  }

  sendError(ctx, 403, 'cross_site', 'Cross-site requests are not accepted');

  return true;
}

export function createFilesMiddleware(): (ctx: Context, next: Next) => Promise<void> {
  const routes = filesRouter.routes() as unknown as (ctx: Context, next: () => Promise<void>) => Promise<void>;

  return async (ctx, next) => {
    if (ctx.path !== '/files' && !ctx.path.startsWith('/files/')) {
      await next();

      return;
    }

    // Private bytes: nothing is stored unless the route says so (the
    // workspace bytes are, under revalidation).
    ctx.set('cache-control', 'no-store');

    if (refuseCrossSite(ctx)) {
      return;
    }

    try {
      await routes(ctx, async () => {});
    } catch (error) {
      console.error('[files] unhandled error:', error);
      sendInternalError(ctx);

      return;
    }

    if (ctx.status === 404 && ctx.body === undefined) {
      sendError(ctx, 404, 'not_found', `No such endpoint: ${ctx.method} ${ctx.path}`);
    }
  };
}

// --------------------------------------------------------------------------
// Secret provisioning: the trusted window (§2 ставка 4). The GET exposes
// field metadata only; the POST hands the values to the existing
// provisioning machinery — values land in storage, the log gets a sanitized
// event, the response carries nothing back. One id namespace over the
// request kinds; a foreign or missing id is the same 404. The key of an
// account authorized by key is asked for by the id of the account's row
// while its link is open (connections: getAccountKeyRequest).

// The one field of the form of an account's key.
const ACCOUNT_KEY_FIELD = 'key';

async function resolveSecretRequest(workspaceId: string, requestId: string): Promise<SecretRequestView | null> {
  const external = await getExternalServerSecretRequest(workspaceId, requestId);

  if (external) {
    return {
      id: external.id,
      kind: 'external-secrets',
      server: external.server,
      fields: external.fields.map(field => ({
        key: field.key,
        label: field.key,
        description: field.description,
        required: true,
        secret: true,
      })),
    };
  }

  const oauthClient = await getOauthClientRequest(workspaceId, requestId);

  if (oauthClient) {
    return {
      id: oauthClient.id,
      kind: 'oauth-client',
      server: oauthClient.server,
      fields: [
        {
          key: 'client_id',
          label: 'Client ID',
          description: 'OAuth client identifier issued by the provider',
          required: true,
          secret: false,
        },
        {
          key: 'client_secret',
          label: 'Client secret',
          description: 'Leave empty for a public client',
          required: false,
          secret: true,
        },
      ],
    };
  }

  const accountKey = await getAccountKeyRequest(workspaceId, requestId);

  if (accountKey) {
    return {
      id: accountKey.id,
      kind: 'account-key',
      server: accountKey.server,
      fields: [
        {
          key: ACCOUNT_KEY_FIELD,
          label: accountKey.label,
          description: accountKey.instructions ?? `The key of your account at ${accountKey.server}`,
          required: true,
          secret: true,
        },
      ],
    };
  }

  return null;
}

router.get('/secret-requests/:id', requireSession, async ctx => {
  const request = await resolveSecretRequest(ctx.state.workspaceId as string, ctx.params.id);

  if (!request) {
    sendError(ctx, 404, 'not_found', 'No such secret request — it may already be fulfilled');

    return;
  }

  const response: SecretRequestResponse = { request };

  ctx.body = prepareObject(response);
});

router.post('/secret-requests/:id', requireSession, async ctx => {
  const workspaceId = ctx.state.workspaceId as string;
  const request = await resolveSecretRequest(workspaceId, ctx.params.id);

  if (!request) {
    sendError(ctx, 404, 'not_found', 'No such secret request — it may already be fulfilled');

    return;
  }

  const body = await readJsonBody(ctx);

  if (!body) {
    return;
  }
  const rawValues = body.values;
  const values: Record<string, string> = {};

  if (typeof rawValues === 'object' && rawValues !== null && !Array.isArray(rawValues)) {
    for (const [key, value] of Object.entries(rawValues)) {
      if (typeof value === 'string') {
        values[key] = value;
      }
    }
  }

  try {
    if (request.kind === 'external-secrets') {
      await provisionExternalServerSecrets(workspaceId, request.id, values);
    } else if (request.kind === 'account-key') {
      await provisionAccountKey(workspaceId, request.id, values[ACCOUNT_KEY_FIELD] ?? '');
    } else {
      await provisionOauthClient(workspaceId, request.id, values.client_id ?? '', values.client_secret ?? '');
    }
  } catch (error) {
    sendError(ctx, 400, 'provisioning_failed', error instanceof Error ? error.message : String(error));

    return;
  }

  const response: ProvisionSecretsResponse = { ok: true };

  ctx.body = prepareObject(response);
});

export function createApiMiddleware(): (ctx: Context, next: Next) => Promise<void> {
  // The router's dispatch wants its own context flavor (params/router); at
  // runtime it only adds those fields, so a plain Koa context is fine here.
  const routes = router.routes() as unknown as (ctx: Context, next: () => Promise<void>) => Promise<void>;

  return async (ctx, next) => {
    if (ctx.path !== '/api' && !ctx.path.startsWith('/api/')) {
      await next();

      return;
    }

    // Everything here is the session's private data of the moment: never
    // stored by the browser or a proxy, refusals and errors included. A
    // route with a reason to differ sets its own (the stored files by id).
    ctx.set('cache-control', 'no-store');

    if (refuseCrossSite(ctx)) {
      return;
    }

    try {
      await routes(ctx, async () => {});
    } catch (error) {
      console.error('[api] unhandled error:', error);
      sendInternalError(ctx);

      return;
    }

    if (ctx.status === 404 && ctx.body === undefined) {
      sendError(ctx, 404, 'not_found', `No such endpoint: ${ctx.method} ${ctx.path}`);
    }
  };
}
