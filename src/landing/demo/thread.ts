// The thread frames (desktop and phone): an engineer's thread at work —
// "Mini-apps: publishing by slug" of the demo workspace, two and a half
// hours in. Its history is the thread's own log, as the server would hand
// it over: the task of the supervisor, a thought, the files read, a child
// thread of the architect with its summary, the report to the supervisor,
// the plan, a question to the operator and the operator's reply, and the
// command running right now. The console draws the feed from these events itself
// (src/console/features/thread-feed) and opens it at its end.
//
// The history comes the way an opened thread gets it: the snapshot knows
// the thread and its session, and the page of the feed the screen asks for
// has "already answered" — the events lie below the snapshot's seq, from
// the thread's own start, and nothing is older.

import type { Event, JsonObject, Thread } from '../../core/contract.ts';
import type { EventPayloads, EventType } from '../../core/event-types.ts';
import { readRoute } from '../../console/lib/router/routes.ts';
import { draftLoadDone } from '../../console/store/drafts/actions.ts';
import { loadThreadEventsDone } from '../../console/store/threads/actions.ts';
import type { ConsoleDemo } from '../console/ConsoleFrame.tsx';
import { MAIN, MAIN_AGENT, ME, MINUTE, clock, event, thread, workspaceQueries, workspaceSnapshot } from './workspace.ts';
import type { Clock } from './workspace.ts';

const SECOND = 1000;

// The thread on screen and the child it started.
const THREAD = 't-slug';
const CHILD = 't-slug-scheme';
const CHILD_AGENT = 'architect';
const CHILD_TITLE = 'Public URL scheme (slug)';

// The checkout the engineer works in.
const REPO = '/home/balabash/app';

const TASK = `**Publishing mini-apps by slug**

Let the user publish an app at \`/p/<slug>\` and unpublish it.

- the slug is set in the app settings and is unique across the system;
- unpublishing frees the slug;
- \`npm run types\` and \`npm run build\` must pass.

Agree on the URL scheme with the architect before you write code. The restart and the migration are yours: one migration, applied on restart.

What is there already: the Apps screen shows a read-only slug, and \`/p/\` answers for the two apps published by hand.

Report back with what changed, what you checked and what is left.`;

const CHILD_TASK = `Review the public URL scheme of mini-apps: an app is published at \`/p/<slug>\`. Which slugs are reserved, how wide is the uniqueness, and what happens to a slug when its app is unpublished?`;

const CHILD_SUMMARY = 'The slug is globally unique; api, p and login are reserved. On unpublishing the slug is not freed right away — the user decides.';

type Envelope = Partial<Pick<Event, 'actor' | 'agentName' | 'threadId' | 'targetThreadId'>>;

// The log of a thread under construction: every event takes the next free
// seq — the first one the seq the thread was created at — at a moment told
// as "so long ago", and is the thread's agent's own unless its envelope
// says otherwise.
function journal(at: Clock, self: Thread, taken: ReadonlySet<bigint>) {
  const events: Event[] = [];
  let seq = self.createdSeq - 1n;
  let tools = 0;

  function add<T extends EventType>(ago: number, type: T, payload: EventPayloads[T], envelope: Envelope = {}): Event {
    do {
      seq += 1n;
    } while (taken.has(seq));

    const written = event(seq, type, at.ago(ago), { agentName: self.agent, threadId: self.id, payload: payload as JsonObject, ...envelope });

    events.push(written);

    return written;
  }

  // A call of a native tool: its start, and its end `took` later — null
  // for a call still running.
  function tool(ago: number, took: number | null, name: string, input: JsonObject, result = '', exitCode?: number): string {
    const toolUseId = `toolu_${String(++tools).padStart(2, '0')}`;

    add(ago, 'session.tool.started', { toolUseId, name, input });

    if (took !== null) {
      add(ago - took, 'session.tool.completed', { toolUseId, name, result, isError: false, ...(exitCode === undefined ? {} : { exitCode }) });
    }

    return toolUseId;
  }

  return { events, add, tool };
}

// The thread's events from its start to now, and the two the child thread's
// row is made of. The opening — the reading and the tracing — is told from
// the thread's start, the rest from now: the architect was asked 51 minutes
// ago, the question to the operator waited for its answer until two minutes
// ago, and the command at the end is still running.
function history(at: Clock, self: Thread, taken: ReadonlySet<bigint>): { events: Event[]; childStarted: Event; childCompleted: Event } {
  const { events, add, tool } = journal(at, self, taken);
  const age = at.now - self.createdAt.getTime();
  const since = (ms: number) => age - ms;
  const apps = `${REPO}/src/api/apps`;
  // The project of both threads; its slug is its id in the demo workspace.
  const project = self.projectId ? { projectId: self.projectId, projectSlug: self.projectId } : {};

  add(since(0), 'thread.started', { agent: self.agent, title: self.title ?? undefined, input: TASK, ...project }, { agentName: MAIN_AGENT, targetThreadId: MAIN });

  add(since(34 * SECOND), 'session.thinking', {
    text: 'Publishing is half there: the route exists, the slug check doesn’t. Read the apps module first, then decide where the check lives.',
    durationMs: 14 * SECOND,
  });

  tool(since(36 * SECOND), 400, 'Grep', { pattern: 'slug', path: `${REPO}/src` }, 'Found 9 files');

  const reads = ['index.ts', 'apps.ts', 'publish.ts', 'manifest.ts', 'routes.ts', 'apps.test.ts'].map((file, i) => tool(since(38 * SECOND + i * 200), 180, 'Read', { file_path: `${apps}/${file}` }));

  add(since(40 * SECOND), 'session.tool.summary', { summary: 'Read 6 files in src/api/apps', precedingToolUseIds: reads });

  add(since(70 * SECOND), 'session.text', { text: 'Publishing is partly in place in `apps.ts`; the slug uniqueness check is missing. Tracing how a published app is served before I touch it.' });

  tool(since(3 * MINUTE), 41 * SECOND, 'Bash', { command: 'npm test -- src/api/apps' }, 'tests 42 · pass 42 · fail 0', 0);
  tool(since(9 * MINUTE), 200, 'Read', { file_path: `${REPO}/src/api/static/public.ts` });
  tool(since(21 * MINUTE), 500, 'Grep', { pattern: '/p/', path: `${REPO}/src` }, 'Found 14 files');
  tool(since(38 * MINUTE), 900, 'Bash', { command: 'curl -sI http://localhost:8080/p/kcal' }, 'HTTP/1.1 200 OK', 0);
  tool(since(59 * MINUTE), 200, 'Read', { file_path: `${REPO}/prisma/schema.prisma` });
  tool(since(80 * MINUTE), 38 * SECOND, 'Bash', { command: 'npm run types' }, '', 0);

  add(58 * MINUTE, 'session.compaction', { trigger: 'auto', preTokens: 183_000, postTokens: 46_000 });

  add(52 * MINUTE, 'session.text', { text: 'The scheme is the open question: what is reserved, and what happens to a slug after unpublishing. I’ll ask the architect to review it.' });

  const childStarted = add(
    51 * MINUTE,
    'thread.started',
    { agent: CHILD_AGENT, title: CHILD_TITLE, input: CHILD_TASK, headless: true, ...project },
    { threadId: CHILD, targetThreadId: self.id },
  );
  const childCompleted = add(29 * MINUTE, 'thread.completed', { summary: { text: CHILD_SUMMARY }, title: CHILD_TITLE }, { agentName: CHILD_AGENT, threadId: CHILD, targetThreadId: self.id });

  add(27 * MINUTE, 'thread.message', { text: 'Scheme agreed with the architect, starting implementation. About 40 minutes.' }, { targetThreadId: MAIN });

  add(26 * MINUTE + 40 * SECOND, 'session.plan', {
    items: [
      { content: 'Check the current publishing', status: 'completed' },
      { content: 'Agree on the URL scheme', status: 'completed' },
      { content: 'Uniqueness check and delayed slug release', status: 'in_progress' },
      { content: 'Migration: unique index', status: 'pending' },
      { content: 'npm run types and npm run build', status: 'pending' },
    ],
  });

  add(25 * MINUTE, 'agent.message', { content: [{ type: 'text', text: 'Free the slug immediately or hold it for 7 days?' }] });

  add(2 * MINUTE, 'user.message', { text: 'Hold it for 7 days, then free it automatically.', identity: { userId: ME.user.userId, displayName: ME.user.displayName }, source: 'web' }, { actor: 'user', agentName: null });

  add(MINUTE + 46 * SECOND, 'session.thinking', { text: 'A hold needs a date, not a flag: `released_at`, and a held slug still counts as taken.', durationMs: 12 * SECOND });

  add(MINUTE + 44 * SECOND, 'session.text', { text: 'Got it. Adding a `released_at` field.' });

  tool(
    40 * SECOND,
    300,
    'Edit',
    {
      file_path: `${apps}/publish.ts`,
      old_string: 'export async function unpublish(app: App) {\n  await setSlug(app.id, null);\n}',
      new_string: 'export async function unpublish(app: App, now = new Date()) {\n  await markReleased(app.id, now);\n}\n\nexport const SLUG_HOLD_DAYS = 7;',
    },
    'The file has been updated.',
  );

  tool(12 * SECOND, null, 'Bash', { command: 'npm run types' });

  return { events, childStarted, childCompleted };
}

export function threadDemo(): ConsoleDemo {
  const at = clock();
  const base = workspaceSnapshot(at);
  const self = base.threads.find(known => known.id === THREAD);

  if (!self) {
    throw new Error(`thread demo: the workspace has no thread ${THREAD}`);
  }

  const taken = new Set(base.threads.filter(known => known !== self).map(known => known.createdSeq));
  const { events, childStarted, childCompleted } = history(at, self, taken);

  const child = thread(at, CHILD, CHILD_AGENT, CHILD_TITLE, self.projectId, at.now - childStarted.createdAt.getTime(), childStarted.seq, {
    parentId: THREAD,
    status: 'completed',
    summary: { text: CHILD_SUMMARY },
    headless: true,
    terminalSeq: childCompleted.seq,
    updatedAt: childCompleted.createdAt,
  });

  return {
    route: readRoute(`/threads/${THREAD}`),
    me: ME,
    snapshot: { ...base, threads: [...base.threads, child] },
    // The answers the opened thread waits for: the page of its feed from
    // the head — the whole history, nothing older — and its draft, empty.
    actions: [loadThreadEventsDone(THREAD, null, events, null), draftLoadDone(THREAD, null, true)],
    queries: workspaceQueries(at),
  };
}
