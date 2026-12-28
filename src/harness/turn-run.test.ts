// The run of turns (turn-run.ts) under an agent that is not the secretary:
// what the agent declares reaches the model's requests and the log — its
// name as the author of what a turn says, of the thread's session.state and
// of the failure's scope, and as the ambient voice of its own transcript;
// its instructions, model, effort, limits and status; the sizes of its
// transcript; its fallback model and its keep-alive window. The model is a
// scripted Anthropic client over the stand (src/test-support/stand.ts); the
// agent's thread is a child of the main thread.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { TestContext } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import { APIError } from 'openai';
import { startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';
import type { TurnAgent, TurnRun } from './turn-run.ts';

type Scripted = { text?: string; calls?: Array<{ name: string; input?: Record<string, unknown> }>; error?: Error };

let stand: Stand;
let prisma: typeof import('../db/client.ts')['prisma'];
let appendEvent: typeof import('../core/append.ts')['appendEvent'];
let startThread: typeof import('../core/threads.ts')['startThread'];
let createTurnRun: typeof import('./turn-run.ts')['createTurnRun'];
let hasActiveTurns: typeof import('./turn-run.ts')['hasActiveTurns'];
let resetPromptState: typeof import('./openai/prompt-builder.ts')['resetPromptState'];

before(async () => {
  stand = await startStand();
  process.env.LLM_BACKEND = 'anthropic';
  ({ prisma } = await import('../db/client.ts'));
  ({ appendEvent } = await import('../core/append.ts'));
  ({ startThread } = await import('../core/threads.ts'));
  ({ createTurnRun, hasActiveTurns } = await import('./turn-run.ts'));
  ({ resetPromptState } = await import('./openai/prompt-builder.ts'));
});

after(() => stand.stop());

const probe: TurnAgent = {
  passport: {
    name: 'probe',
    description: 'A probe of the run of turns.',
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
    transcript: { charLimit: 100_000, maxTotalChars: 100_000, historyLimit: 12 },
    limits: { maxIterations: 2, maxOutputTokens: 777 },
    keepaliveWindowMs: 0,
    status: async ({ threadId }) => `[probe status of ${threadId}]`,
  },
};

// The probe with some of its turn settings changed.
const probeWith = (turns: Partial<TurnAgent['turns']>): TurnAgent => ({ ...probe, turns: { ...probe.turns, ...turns } });

// A scripted model: one response per request, in order — text, tool calls
// or an error; past the script it ends the turn in silence. Records the
// requests as the wire would have carried them.
function scripted(script: Scripted[] = []) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client = { messages: { create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
    requests.push(structuredClone(params));
    const n = requests.length;
    const step = script[n - 1] ?? {};
    if (step.error) throw step.error;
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

  return { client, requests };
}

async function probeThread(): Promise<string> {
  const thread = await startThread({
    workspaceId: stand.workspaceId,
    parentThreadId: stand.mainThreadId,
    agent: 'probe',
    title: 'Probe',
    input: 'Probe the run',
    actor: 'agent',
    agentName: 'coordinator',
  });

  return thread.id;
}

async function said(threadId: string, text: string) {
  const result = await appendEvent({ type: 'user.message', actor: 'user', workspaceId: stand.workspaceId, threadId, payload: { text, source: 'web', identity: { displayName: 'Operator' } } });
  assert.ok(result.written);

  return result.event;
}

// The thread's log past `after`, oldest first; a session.state reads with its state.
async function logged(threadId: string, afterSeq = 0n) {
  const rows = await prisma.event.findMany({ where: { threadId, seq: { gt: afterSeq } }, orderBy: { seq: 'asc' } });

  return rows.map(row => ({
    type: row.type === 'session.state' ? `session.state:${(row.payload as { state: string }).state}` : row.type,
    agentName: row.agentName,
    payload: row.payload as Record<string, unknown>,
  }));
}

// One wake, waited to its end: the loop is done and its `wait` is written.
async function wake(t: TestContext, run: TurnRun, threadId: string, text: string) {
  const event = await said(threadId, text);

  run.accept(event);
  await t.waitFor(async () => {
    assert.equal(hasActiveTurns(), false);
    assert.equal((await logged(threadId, event.seq)).at(-1)?.type, 'session.state:wait');
  }, { timeout: 10_000 });

  return event;
}

// The event lines of a transcript chunk (the time markers left out).
function lines(chunk: Anthropic.MessageParam): Array<Record<string, unknown>> {
  const [block] = chunk.content as Anthropic.TextBlockParam[];

  return block!.text.split('\n').map(line => JSON.parse(line)).filter(line => line.type !== 'system.time');
}

const chunksOf = (request: Anthropic.MessageCreateParamsNonStreaming) => request.messages.filter(message => message.role === 'user');

test('the requests and the log carry what the agent declares', async t => {
  const threadId = await probeThread();
  const model = scripted([{ text: 'Hello from the probe' }]);
  const run = createTurnRun(probe, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: model.client, keepaliveIntervalMs: 10 });

  // A word of the secretary addressed to the thread: another agent's voice in the probe's transcript.
  const fromParent = await appendEvent({
    type: 'thread.message', actor: 'agent', agentName: 'coordinator', workspaceId: stand.workspaceId,
    threadId: stand.mainThreadId, targetThreadId: threadId, payload: { text: 'A word from the secretary' },
  });
  assert.ok(fromParent.written);

  await wake(t, run, threadId, 'Hello');

  const [request] = model.requests;
  assert.equal(model.requests.length, 1);
  assert.equal(request!.model, 'probe-model');
  assert.equal(request!.max_tokens, 777);
  assert.deepEqual(request!.output_config, { effort: 'high' });
  const [system] = request!.system as Anthropic.TextBlockParam[];
  assert.match(system!.text, /^You are a probe\.\n\nUse tool calls until you have handled the newest events\./);
  assert.match(system!.text, /\n\nCatalog guide\n/);
  assert.deepEqual(request!.messages.at(-1), { role: 'system', content: `[probe status of ${threadId}]` });
  // The grant is the passport's: the probe has no agents to start and no node of the secretary's.
  const tools = request!.tools!.map(tool => ('name' in tool ? tool.name : ''));
  assert.ok(tools.includes('projects_list') && tools.includes('get_event'));
  assert.ok(!tools.includes('spawn_agent') && !tools.includes('schedule_list'));

  // What the turn said is the probe's message in its thread; the course of the thread is its too.
  const log = await logged(threadId);
  assert.deepEqual(log.filter(event => event.type !== 'thread.started' && event.type !== 'user.message').map(event => [event.type, event.agentName]), [
    ['session.state:run', 'probe'],
    ['agent.message', 'probe'],
    ['session.state:wait', 'probe'],
  ]);

  // No ping follows: the agent's keep-alive window is zero.
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(model.requests.length, 1);

  // The next turn reads the probe's own message without an author and the secretary's with one.
  await wake(t, run, threadId, 'Again');
  const transcript = chunksOf(model.requests[1]!).flatMap(lines);
  const own = transcript.find(line => line.type === 'agent.message');
  const foreign = transcript.find(line => line.type === 'thread.message');
  assert.deepEqual([own?.text, own?.agent], ['Hello from the probe', undefined]);
  assert.deepEqual([foreign?.text, foreign?.agent], ['A word from the secretary', 'coordinator']);
});

test('a turn past the agent’s iteration limit fails under the agent’s scope', async t => {
  const threadId = await probeThread();
  const calling = { calls: [{ name: 'describe', input: { name: 'projects' } }] };
  const model = scripted([calling, calling, calling]);
  const run = createTurnRun(probe, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: model.client });

  const event = await wake(t, run, threadId, 'Loop');

  assert.equal(model.requests.length, 2);
  const exceptions = (await logged(threadId, event.seq)).filter(entry => entry.type === 'system.exception');
  assert.deepEqual(exceptions.map(entry => entry.payload), [
    { scope: 'probe-turn', error: 'turn did not end within 2 iterations (the model kept calling tools)', model: 'probe-model' },
  ]);
});

test('a turn the backend cannot serve is retried on the agent’s fallback model', async t => {
  const threadId = await probeThread();
  const model = scripted([{ error: APIError.generate(500, { error: { message: 'Cannot connect to host' } }, undefined, new Headers()) }]);
  const run = createTurnRun(probeWith({ fallbackModel: 'spare-model' }), { threadId, workspaceId: stand.workspaceId }, { anthropicClient: model.client });

  const event = await wake(t, run, threadId, 'Hello');

  assert.deepEqual(model.requests.map(request => request.model), ['probe-model', 'spare-model']);
  const exceptions = (await logged(threadId, event.seq)).filter(entry => entry.type === 'system.exception');
  assert.deepEqual(exceptions.map(entry => [entry.payload.scope, entry.payload.model, entry.payload.fallbackModel]), [['probe-turn', 'probe-model', 'spare-model']]);
});

test('the transcript has the agent’s sizes: the snapshot window, the budget of a rebuild, the room of the frozen chunks', async t => {
  const threadId = await probeThread();

  // Twenty events before the first turn: more than any window below.
  for (let n = 1; n <= 20; n += 1) {
    await said(threadId, `message ${n}`);
  }

  // The window: of 22 events the turn sees the newest twelve.
  const wide = scripted();
  await wake(t, createTurnRun(probe, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: wide.client }), threadId, 'wide');
  assert.equal(chunksOf(wide.requests[0]!).length, 1);
  assert.equal(chunksOf(wide.requests[0]!).flatMap(lines).length, 12);

  // The budget: a rebuild that cannot afford the window keeps the ten newest events the transcript never drops.
  resetPromptState(threadId);
  const narrow = scripted();
  const tight = probeWith({ transcript: { ...probe.turns.transcript, charLimit: 200 } });
  await wake(t, createTurnRun(tight, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: narrow.client }), threadId, 'narrow');
  assert.equal(chunksOf(narrow.requests[0]!).flatMap(lines).length, 10);

  // The room of the frozen chunks: with room the next turn appends a chunk, without it the transcript is rebuilt into one.
  resetPromptState(threadId);
  const roomy = scripted();
  const roomyRun = createTurnRun(probe, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: roomy.client });
  await wake(t, roomyRun, threadId, 'first');
  await wake(t, roomyRun, threadId, 'second');
  assert.deepEqual(roomy.requests.map(request => chunksOf(request).length), [1, 2]);

  resetPromptState(threadId);
  const cramped = scripted();
  const crampedRun = createTurnRun(probeWith({ transcript: { ...probe.turns.transcript, maxTotalChars: 1 } }), { threadId, workspaceId: stand.workspaceId }, { anthropicClient: cramped.client });
  await wake(t, crampedRun, threadId, 'first');
  await wake(t, crampedRun, threadId, 'second');
  assert.deepEqual(cramped.requests.map(request => chunksOf(request).length), [1, 1]);
});

test('a thread that holds a charter reads it whole at the end of its instructions: a write changes the head once, the ping carries the same head', async t => {
  const threadId = await probeThread();
  const keeper: TurnAgent = {
    passport: { ...probe.passport, access: { nodes: ['projects'], addRoot: ['get_event', 'set_charter'] } },
    turns: { ...probe.turns, charter: true, keepaliveWindowMs: 60_000 },
  };
  const charter = 'Goal: probe the charter. Done when the probe says so.';
  const model = scripted([{ calls: [{ name: 'set_charter', input: { text: charter } }] }, { text: 'Written' }]);
  const run = createTurnRun(keeper, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: model.client, keepaliveIntervalMs: 10 });
  t.after(() => run.abort());

  const systemOf = (request: Anthropic.MessageCreateParamsNonStreaming) => (request.system as Anthropic.TextBlockParam[])[0]!.text;
  const turns = () => model.requests.filter(request => request.max_tokens > 0);
  const pings = () => model.requests.filter(request => request.max_tokens === 0);

  // Before a charter is written the instructions close with the word that there is none — to the end of the turn that writes it.
  await wake(t, run, threadId, 'Here is the task');
  assert.equal(turns().length, 2);
  for (const request of turns()) {
    assert.match(systemOf(request), /\n\nThe charter of this thread: none is written yet\.$/);
  }
  const [written] = (await logged(threadId)).filter(event => event.type === 'thread.charter');
  assert.deepEqual([written?.agentName, written?.payload], ['probe', { text: charter }]);
  const { seq } = await prisma.event.findFirstOrThrow({ where: { threadId, type: 'thread.charter' } });

  // The head the prefix was written under is gone: nothing is kept warm until the next turn.
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(pings().length, 0);

  // The next turn reads the charter whole in its instructions, over a transcript rebuilt once — and the text is not in the transcript.
  await wake(t, run, threadId, 'Go on');
  const second = turns()[2]!;
  assert.ok(systemOf(second).endsWith(`\n\nThe charter of this thread, as event ${seq} wrote it:\n\n<charter>\n${charter}\n</charter>`));
  assert.equal(chunksOf(second).length, 1);
  const transcript = chunksOf(second).flatMap(lines);
  assert.deepEqual(transcript.find(line => line.type === 'tool.call.started'), { seq: transcript.find(line => line.type === 'tool.call.started')!.seq, type: 'tool.call.started', functionName: 'set_charter', input: { chars: charter.length } });
  const mark = transcript.find(line => line.type === 'thread.charter');
  assert.deepEqual([mark?.seq, mark?.chars, mark?.text], [Number(seq), charter.length, undefined]);
  assert.ok(!JSON.stringify(second.messages).includes(charter));

  // The ping is the turn's request up to its prefix: the same instructions, charter included.
  await t.waitFor(() => assert.ok(pings().length > 0), { timeout: 10_000 });
  assert.equal(systemOf(pings()[0]!), systemOf(second));

  // The head stands: the turns after the write extend each other again.
  await wake(t, run, threadId, 'And on');
  const third = turns()[3]!;
  assert.equal(systemOf(third), systemOf(second));
  assert.equal(chunksOf(third).length, 2);

  // The charter does not age: its event far behind the snapshot window, the instructions still carry it.
  for (let n = 1; n <= 20; n += 1) {
    await said(threadId, `message ${n}`);
  }
  await wake(t, run, threadId, 'Much later');
  const late = turns().at(-1)!;
  assert.equal(systemOf(late), systemOf(second));
  assert.ok(!chunksOf(late).flatMap(lines).some(line => line.type === 'thread.charter'));

  // A second write replaces the first, whole.
  const rewritten = await appendEvent({ type: 'thread.charter', actor: 'agent', agentName: 'probe', workspaceId: stand.workspaceId, threadId, payload: { text: 'Goal: a new one.' } });
  assert.ok(rewritten.written);
  await wake(t, run, threadId, 'The charter changed');
  assert.ok(systemOf(turns().at(-1)!).endsWith(`as event ${rewritten.event.seq} wrote it:\n\n<charter>\nGoal: a new one.\n</charter>`));
  assert.ok(!systemOf(turns().at(-1)!).includes(charter));
});

test('an agent that holds no charter has none in its instructions, whatever its thread wrote', async t => {
  const threadId = await probeThread();
  const model = scripted();
  const written = await appendEvent({ type: 'thread.charter', actor: 'agent', agentName: 'probe', workspaceId: stand.workspaceId, threadId, payload: { text: 'Not for this agent.' } });
  assert.ok(written.written);

  await wake(t, createTurnRun(probe, { threadId, workspaceId: stand.workspaceId }, { anthropicClient: model.client }), threadId, 'Hello');
  assert.ok(!JSON.stringify(model.requests[0]).includes('charter of this thread'));
  assert.ok(!JSON.stringify(model.requests[0]).includes('Not for this agent.'));
});
