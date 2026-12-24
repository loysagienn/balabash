// The life of a child thread whose agent runs on turns
// (turn-agent-runtime.ts over src/harness/turn-run.ts), under the real
// router over the stand (src/test-support/stand.ts): its thread.started
// spawns the run and is its first turn; a message of the user, a message of
// a child and a request to finish wake it; a report left by end_thread
// completes the thread once the turn has run its course; Stop cuts the turn
// in flight and leaves the run; a cancel ends the thread with its
// descendants and no turn follows; a boot leaves the thread alone, settles
// the `run` a dead process left and wakes it with system.restarted, on which
// its run rises again; the restart's window names it among the busy threads
// while its turn is in flight. The model is a scripted Anthropic client.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import { startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';
import type { Event, JsonObject, Thread } from '../core/contract.ts';
import type { Consumer } from '../core/consumers.ts';
import type { TurnAgent } from '../harness/turn-run.ts';

type Step = { text?: string; calls?: Array<{ name: string; input?: Record<string, unknown> }>; hold?: Promise<void> };

let stand: Stand;
let prisma: typeof import('../db/client.ts')['prisma'];
let appendEvent: typeof import('../core/append.ts')['appendEvent'];
let threads: typeof import('../core/threads.ts');
let runs: typeof import('../runtime/runs.ts');
let turnRun: typeof import('../harness/turn-run.ts');
let router: Consumer;

// The scripted model: the steps queued are answered in order, one per
// request; with none queued a request ends the turn in silence. A step
// with `hold` keeps its request in flight until the promise resolves. Every
// request is recorded.
const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
const script: Step[] = [];

// A promise to hold a request with, and its release.
function held(): { hold: Promise<void>; release: () => void } {
  let release!: () => void;
  const hold = new Promise<void>(resolve => (release = resolve));

  return { hold, release };
}

const client = { messages: { create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
  requests.push(structuredClone(params));
  const n = requests.length;
  const step = script.shift() ?? {};

  await step.hold;

  return {
    id: `msg-${n}`, type: 'message', role: 'assistant', model: params.model, stop_sequence: null, stop_details: null,
    usage: { input_tokens: 1, output_tokens: 1 },
    stop_reason: step.calls?.length ? 'tool_use' : 'end_turn',
    content: [
      ...(step.text ? [{ type: 'text', text: step.text, citations: null }] : []),
      ...(step.calls ?? []).map((call, index) => ({ type: 'tool_use', id: `call-${n}-${index}`, name: call.name, input: call.input ?? {}, caller: { type: 'direct' } })),
    ],
  } as unknown as Anthropic.Message;
} } };

const probe: TurnAgent = {
  passport: {
    name: 'probe',
    description: 'A probe of the threads run on turns.',
    modes: ['user'],
    defaultMode: 'user',
    access: { nodes: ['projects'], addRoot: ['get_event'] },
  },
  turns: {
    instructions: turnContract => `You are a probe.\n\n${turnContract}`,
    charter: false,
    model: 'probe-model',
    fallbackModel: null,
    effort: 'high',
    transcript: { charLimit: 50_000, maxTotalChars: 200_000, historyLimit: 400 },
    limits: { maxIterations: 8, maxOutputTokens: 1000 },
    keepaliveWindowMs: 0,
    status: async ({ threadId }) => `[probe status of ${threadId}]`,
  },
};

// The runs of the other children (a session agent's thread): what the
// router did with them.
const sessionRuns: string[] = [];

before(async () => {
  stand = await startStand();
  process.env.LLM_BACKEND = 'anthropic';
  ({ prisma } = await import('../db/client.ts'));
  ({ appendEvent } = await import('../core/append.ts'));
  threads = await import('../core/threads.ts');
  runs = await import('../runtime/runs.ts');
  turnRun = await import('../harness/turn-run.ts');

  const { startThreadRouter } = await import('../runtime/router.ts');
  const { riseTurnAgentRun, spawnTurnAgentRun } = await import('./turn-agent-runtime.ts');
  const deps = { agent: probe, anthropicClient: client };
  const sessionRun = (thread: Thread) => ({
    accept: () => void sessionRuns.push(`accept ${thread.id}`),
    interrupt: () => void sessionRuns.push(`interrupt ${thread.id}`),
    abort: () => void sessionRuns.push(`abort ${thread.id}`),
  });

  // The hooks as the app installs them (src/app.ts), the session agents' runs faked.
  router = startThreadRouter({
    createRun: thread => (thread.turns ? riseTurnAgentRun(thread, deps) : null),
    spawnRun: async (thread, startedEvent) => (thread.turns ? spawnTurnAgentRun(thread, startedEvent, deps) : sessionRun(thread)),
  });
});

after(async () => {
  router?.stop();
  await stand.stop();
});

async function until<T>(read: () => Promise<T | null | undefined | false> | T | null | undefined | false, what: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const value = await read();

    if (value) {
      return value;
    }

    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${what}`);
    }

    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// The thread's own log past `afterSeq`, oldest first; a session.state reads with its state.
async function logged(threadId: string, afterSeq = 0n) {
  const rows = await prisma.event.findMany({ where: { threadId, seq: { gt: afterSeq } }, orderBy: { seq: 'asc' } });

  return rows.map(row => ({
    type: row.type === 'session.state' ? `session.state:${(row.payload as { state: string }).state}` : row.type,
    agentName: row.agentName,
    payload: row.payload as Record<string, unknown>,
  }));
}

// The loop of the thread is done past `afterSeq`: no turn in flight, `wait` written last.
async function idle(threadId: string, afterSeq: bigint): Promise<void> {
  await until(async () => !turnRun.threadsWithActiveTurns().includes(threadId) && (await logged(threadId, afterSeq)).at(-1)?.type === 'session.state:wait', `thread ${threadId} to settle`);
}

// The router has handled the event: its cursor is past it.
async function routed(event: Event): Promise<void> {
  await until(async () => {
    const cursor = await prisma.eventConsumer.findUnique({ where: { name: 'thread-router' } });

    return cursor !== null && cursor.lastSeq >= event.seq;
  }, `the router to pass event ${event.seq}`);
}

async function headSeq(): Promise<bigint> {
  const row = await prisma.event.findFirst({ orderBy: { seq: 'desc' }, select: { seq: true } });

  return row?.seq ?? 0n;
}

// A probe thread, started the way spawn_agent starts one, with its first turn done.
async function startProbe(): Promise<Thread> {
  const from = await headSeq();
  const thread = await threads.startThread({
    workspaceId: stand.workspaceId,
    parentThreadId: stand.mainThreadId,
    agent: 'probe',
    title: 'Probe',
    input: 'Probe the task',
    turns: true,
    actor: 'agent',
    agentName: 'coordinator',
  });

  await idle(thread.id, from);

  return thread;
}

async function said(threadId: string, text: string): Promise<Event> {
  const result = await appendEvent({ type: 'user.message', actor: 'user', workspaceId: stand.workspaceId, threadId, payload: { text, source: 'web', identity: { displayName: 'Operator' } } });

  assert.ok(result.written);

  return result.event;
}

// A command of the user at the parent, one hop down — what the console's buttons write.
async function command(type: string, threadId: string, payload: JsonObject = {}): Promise<Event> {
  const result = await appendEvent({ type, actor: 'user', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, targetThreadId: threadId, payload });

  assert.ok(result.written);

  return result.event;
}

// The event lines of the transcript a request carried.
function transcriptOf(request: Anthropic.MessageCreateParamsNonStreaming): Array<Record<string, unknown>> {
  return request.messages
    .filter(message => message.role === 'user')
    .flatMap(message => (message.content as Anthropic.TextBlockParam[])[0]!.text.split('\n'))
    .map(line => JSON.parse(line))
    .filter(line => line.type !== 'system.time');
}

const REPORT = { title: 'Probe done', description: 'The probe was asked to finish and did.', summary: 'Everything probed.', friction: 'none' };

test('thread.started spawns the run and is its first turn; the user and a child wake it', async () => {
  const before = requests.length;

  script.push({ text: 'On it' });
  const thread = await startProbe();

  assert.equal(thread.turns, true);
  assert.equal(requests.length, before + 1);
  assert.ok(runs.getRun(thread.id));
  // The spawn prompt is read in the transcript; the status is the agent's.
  const first = requests.at(-1)!;
  assert.deepEqual(transcriptOf(first).map(line => [line.type, line.input]), [['thread.started', 'Probe the task']]);
  assert.deepEqual(first.messages.at(-1), { role: 'system', content: `[probe status of ${thread.id}]` });
  assert.deepEqual((await logged(thread.id)).map(event => [event.type, event.agentName]), [
    ['thread.started', 'coordinator'],
    ['session.state:run', 'probe'],
    ['agent.message', 'probe'],
    ['session.state:wait', 'probe'],
  ]);

  // The user's word in the thread.
  const message = await said(thread.id, 'Go on');
  await idle(thread.id, message.seq);
  assert.equal(requests.length, before + 2);
  assert.equal(transcriptOf(requests.at(-1)!).at(-1)?.text, 'Go on');

  // A headless child's reply, addressed to the thread.
  const child = await threads.startThread({ workspaceId: stand.workspaceId, parentThreadId: thread.id, agent: 'browser', title: 'Child', input: 'Look', headless: true, actor: 'agent', agentName: 'probe' });
  const reply = await appendEvent({ type: 'thread.message', actor: 'agent', agentName: 'browser', workspaceId: stand.workspaceId, threadId: child.id, targetThreadId: thread.id, payload: { text: 'Looked' } });
  assert.ok(reply.written);
  await until(() => requests.length === before + 3, 'the turn on the child’s message');
  const last = transcriptOf(requests.at(-1)!).at(-1)!;
  assert.deepEqual([last.type, last.agent, last.threadId, last.text], ['thread.message', 'browser', child.id, 'Looked']);
});

test('a request to finish reads as one in the thread’s own transcript, and end_thread completes the thread after its turn', async () => {
  const thread = await startProbe();
  const before = requests.length;

  script.push({ calls: [{ name: 'end_thread', input: REPORT }] }, { text: 'Goodbye' });
  const finish = await command('thread.finish', thread.id, { reason: 'finished_by_user' });
  const completed = await until(async () => (await logged(thread.id, finish.seq)).find(event => event.type === 'thread.completed'), 'the thread to complete');

  const line = transcriptOf(requests[before]!).at(-1)!;
  assert.equal(line.type, 'thread.finish');
  assert.match(String(line.request), /^\[The user asks you to finish this thread\]/);
  assert.equal(line.targetThreadId, undefined);

  // The turn ran its course — the call, then the goodbye — and only then the terminal.
  assert.equal(requests.length, before + 2);
  assert.deepEqual((await logged(thread.id, finish.seq)).map(event => event.type), [
    'session.state:run', 'tool.call.started', 'tool.call.completed', 'agent.message', 'session.state:wait', 'thread.completed',
  ]);
  assert.equal(completed.agentName, 'probe');
  assert.deepEqual(completed.payload, { summary: { text: 'Everything probed.' }, title: 'Probe done', description: 'The probe was asked to finish and did.', friction: null });

  const row = await threads.getThread(thread.id);
  assert.deepEqual([row?.status, row?.title, row?.summary], ['completed', 'Probe done', { text: 'Everything probed.' }]);
  // The routed terminal drops the run; nothing runs after it.
  await until(() => runs.getRun(thread.id) === null, 'the run to be dropped');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(requests.length, before + 2);
});

test('Stop cuts the turn in flight: the answer that came to it is dropped, a report left in it too, and the run stays', async () => {
  const thread = await startProbe();
  const before = requests.length;

  // Stop arrives while the model thinks: the calls it answers with are not made.
  const first = held();
  script.push({ hold: first.hold, calls: [{ name: 'end_thread', input: REPORT }, { name: 'projects_list' }] });
  const message = await said(thread.id, 'Finish');
  await until(() => requests.length === before + 1, 'the request in flight');
  await routed(await command('thread.interrupt', thread.id));
  first.release();
  await idle(thread.id, message.seq);

  assert.deepEqual((await logged(thread.id, message.seq)).map(event => event.type), ['session.state:run', 'session.state:wait']);
  assert.equal((await threads.getThread(thread.id))?.status, 'active');
  assert.ok(runs.getRun(thread.id));

  // Stop arrives while the model says its goodbye after end_thread: the goodbye
  // is not said, the report goes with the cut turn and the thread stays open.
  const last = held();
  script.push({ calls: [{ name: 'end_thread', input: REPORT }] }, { hold: last.hold, text: 'Goodbye' });
  const again = await said(thread.id, 'Finish now');
  await until(() => requests.length === before + 3, 'the last request in flight');
  await routed(await command('thread.interrupt', thread.id));
  last.release();
  await idle(thread.id, again.seq);

  assert.deepEqual((await logged(thread.id, again.seq)).map(event => event.type), ['session.state:run', 'tool.call.started', 'tool.call.completed', 'session.state:wait']);
  assert.equal((await threads.getThread(thread.id))?.status, 'active');

  // The run goes on with the next message, and the dropped report ends nothing.
  script.push({ text: 'Still here' });
  const next = await said(thread.id, 'Are you there?');
  await idle(thread.id, next.seq);
  assert.equal(requests.length, before + 4);
  assert.deepEqual((await logged(thread.id, next.seq)).map(event => event.type), ['session.state:run', 'agent.message', 'session.state:wait']);
  assert.equal((await threads.getThread(thread.id))?.status, 'active');
});

test('a cancel ends the thread with its descendants; the turn in flight is cut and no turn follows', async () => {
  const thread = await startProbe();
  const child = await threads.startThread({ workspaceId: stand.workspaceId, parentThreadId: thread.id, agent: 'browser', title: 'Child', input: 'Look', headless: true, actor: 'agent', agentName: 'probe' });
  const before = requests.length;
  const { hold, release } = held();

  script.push({ hold, calls: [{ name: 'projects_list' }] });
  const message = await said(thread.id, 'Work');
  await until(() => requests.length === before + 1, 'the request in flight');
  await command('thread.cancel', thread.id, { reason: 'cancelled_by_user' });
  await until(async () => (await threads.getThread(child.id))?.status === 'cancelled', 'the cascade');
  await until(() => runs.getRun(thread.id) === null, 'the run to be dropped');
  release();
  await until(() => !turnRun.threadsWithActiveTurns().includes(thread.id), 'the cut turn to unwind');

  assert.equal((await threads.getThread(thread.id))?.status, 'cancelled');
  assert.ok(sessionRuns.includes(`abort ${child.id}`));
  // Nothing of the cut turn after the terminal: no call, no state, no failure.
  const tail = (await logged(thread.id, message.seq)).map(event => event.type);
  assert.deepEqual(tail, ['session.state:run', 'thread.cancelled']);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(requests.length, before + 1);
});

test('a boot leaves the thread alone, settles the state a dead process left and wakes it; the run rises on the wake', async () => {
  const thread = await startProbe();
  const { tombstoneUnresumableThreads, resumeThreadRuns } = await import('./resume-runs.ts');
  const { completePendingRestarts } = await import('../runtime/restart.ts');

  // The process died mid-turn: `run` is the last state, and its memory is gone.
  const left = await appendEvent({ type: 'session.state', actor: 'agent', agentName: 'probe', workspaceId: stand.workspaceId, threadId: thread.id, payload: { state: 'run' } });
  assert.ok(left.written);
  runs.abortAndDropRun(thread.id, 'process gone');

  // Neither pass of the boot's sweep knows the thread; the restart's window does not wait for it by its journal.
  assert.ok(!(await threads.listActiveChildThreads()).some(listed => listed.id === thread.id));
  assert.ok(!(await threads.listBusyRunThreads()).some(listed => listed.id === thread.id));
  assert.ok((await threads.listActiveTurnThreads()).some(listed => listed.id === thread.id));
  await tombstoneUnresumableThreads();
  await resumeThreadRuns();
  assert.equal((await threads.getThread(thread.id))?.status, 'active');
  assert.equal(runs.getRun(thread.id), null);

  assert.ok((await turnRun.settleLeftRunning(await threads.listActiveTurnThreads())) >= 1);
  assert.equal((await logged(thread.id, left.event.seq)).at(-1)?.type, 'session.state:wait');

  // The fresh process tells the thread it restarted, and the event is a turn.
  // (Every probe thread the tests above left active is woken too; this one's turn is told by its status.)
  const before = requests.length;
  const from = await headSeq();

  await completePendingRestarts({ migrationsError: 'migration 42 failed' });
  await idle(thread.id, from);

  const turn = requests.slice(before).find(request => request.messages.at(-1)?.content === `[probe status of ${thread.id}]`);
  assert.ok(turn);
  const wake = transcriptOf(turn).at(-1)!;
  assert.deepEqual(wake, { seq: wake.seq, type: 'system.restarted', note: 'the Balabash app restarted; this thread goes on', migrationsFailed: 'migration 42 failed' });
  assert.ok(runs.getRun(thread.id));
  assert.deepEqual((await logged(thread.id, from)).map(event => event.type), ['session.state:run', 'session.state:wait']);
});

test('the restart’s window names a child thread with a turn in flight among the busy threads, not as the secretary’s turn', async () => {
  const thread = await startProbe();
  const { startRestartModule, getPendingRestart } = await import('../runtime/restart.ts');
  const restarts = startRestartModule({
    isBusy: turnRun.hasActiveTurns,
    turnThreads: turnRun.threadsWithActiveTurns,
    hasProgramWork: () => false,
    hasRemoteWork: () => false,
    hasDeliveryWork: () => false,
    onRestartWindow: () => assert.fail('the window must not open'),
    pollIntervalMs: 30,
  });
  const { hold, release } = held();

  try {
    const before = requests.length;

    script.push({ hold });
    const message = await said(thread.id, 'Work');
    await until(() => requests.length === before + 1, 'the request in flight');
    const request = await appendEvent({ type: 'system.restart.requested', actor: 'system', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { reason: 'probe' } });
    assert.ok(request.written);

    const waiting = await until(() => {
      const pending = getPendingRestart(stand.workspaceId);

      return pending?.seq === Number(request.event.seq) ? pending.waiting : null;
    }, 'the window’s first poll');

    assert.deepEqual(waiting.threads.map(busy => busy.id), [thread.id]);
    assert.equal(waiting.secretaryTurn, false);
    release();
    await idle(thread.id, message.seq);
  } finally {
    release();
    restarts.stop();
  }
});
