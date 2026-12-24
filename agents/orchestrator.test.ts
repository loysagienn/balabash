// The orchestrator as it is declared, over the stand (src/test-support/
// stand.ts) with the router's real hooks for the threads run on turns: the
// secretary starts it with spawn_agent like any agent — its thread is a
// user-facing thread run on turns; its first turn reads the spawn prompt
// under the orchestrator's role, with its own settings, grant and status,
// its instructions closed by the charter of the thread;
// the sub-agent it starts is a headless child of its thread, listed in the
// status of its next turn with its state and the count against the ceiling
// of open children. The model is a scripted Anthropic client.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import { startStand } from '../src/test-support/stand.ts';
import type { Stand } from '../src/test-support/stand.ts';
import type { Consumer } from '../src/core/consumers.ts';

type Step = { text?: string; calls?: Array<{ name: string; input?: Record<string, unknown> }> };

let stand: Stand;
let router: Consumer;
const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
const script: Step[] = [];

const client = { messages: { create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
  requests.push(structuredClone(params));
  const n = requests.length;
  const step = script.shift() ?? {};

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

before(async () => {
  stand = await startStand();
  process.env.LLM_BACKEND = 'anthropic';
  process.env.MAIN_ANTHROPIC_MODEL = 'stand-model';

  const { loadAgents } = await import('../src/capabilities/agent-catalog.ts');
  const { startThreadRouter } = await import('../src/runtime/router.ts');
  const { riseTurnAgentRun, spawnTurnAgentRun } = await import('../src/capabilities/turn-agent-runtime.ts');

  loadAgents();
  // The hooks as the app installs them (src/app.ts); a session agent's run is not started here.
  router = startThreadRouter({
    createRun: thread => (thread.turns ? riseTurnAgentRun(thread, { anthropicClient: client }) : null),
    spawnRun: async (thread, startedEvent) =>
      thread.turns ? spawnTurnAgentRun(thread, startedEvent, { anthropicClient: client }) : { accept: () => {}, abort: () => {}, interrupt: () => {} },
  });
});

after(async () => {
  router?.stop();
  delete process.env.MAIN_ANTHROPIC_MODEL;
  await stand.stop();
});

async function until<T>(read: () => Promise<T | null | undefined | false> | T | null | undefined | false, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;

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

test('the secretary starts the orchestrator; its turn runs under its own role, settings and grant; it starts a headless sub-agent', async () => {
  const { coordinatorPort } = await import('../src/coordinator/port.ts');
  const { catalogOpenings } = await import('../src/harness/openai/prompt-builder.ts');
  const { getThread, listThreads } = await import('../src/core/threads.ts');
  const { threadsWithActiveTurns } = await import('../src/harness/turn-run.ts');
  const { prisma } = await import('../src/db/client.ts');
  const { workspaceId, mainThreadId } = stand;

  // The orchestrator answers its first turn by starting a manager and saying so.
  script.push(
    { calls: [{ name: 'spawn_agent', input: { agent: 'manager', title: 'Look at the page', prompt: 'Open example.com and tell me its title.' } }] },
    { text: 'Started a manager.' },
  );

  const port = await coordinatorPort(workspaceId, mainThreadId);
  const spawned = await port.dispatch(
    { callId: 'spawn', name: 'spawn_agent', arguments: JSON.stringify({ agent: 'orchestrator', title: 'A long task', prompt: 'Carry the long task.' }) },
    catalogOpenings(mainThreadId),
  );
  assert.ok(spawned.kind === 'catalog' && !spawned.isError, JSON.stringify(spawned));
  const { threadId, headless } = JSON.parse(spawned.text) as { threadId: string; headless: boolean };

  // A user-facing thread run on turns, the secretary's child.
  const thread = await getThread(threadId);
  assert.deepEqual([thread?.agent, thread?.turns, thread?.headless, headless, thread?.parentId], ['orchestrator', true, false, false, mainThreadId]);

  await until(() => requests.length >= 2 && !threadsWithActiveTurns().includes(threadId), 'the orchestrator’s first turn');

  const [first] = requests;
  assert.equal(first!.model, 'stand-model');
  assert.equal(first!.max_tokens, 20_000);
  assert.deepEqual(first!.output_config, { effort: 'high' });
  const system = (first!.system as Anthropic.TextBlockParam[])[0]!.text;
  assert.match(system, /^You are Balabash's orchestrator, talking to the user directly in a dedicated thread\./);
  assert.match(system, /Use tool calls until you have handled the newest events\./);
  // The thread holds a charter, and none is written yet: the instructions close with that word.
  assert.match(system, /\n\nThe charter of this thread: none is written yet\.$/);
  // The agents it can start are the ones its declaration names.
  const startable = system.slice(system.indexOf('Agents you can start:')).split('\n\n')[0]!.split('\n').slice(1).map(line => (JSON.parse(line) as { name: string }).name);
  assert.deepEqual(startable, ['codex', 'designer', 'gardener', 'image_generator', 'manager']);
  // Its grant: the thread verbs, the workspace and the projects — and no node of the secretary's own.
  const tools = first!.tools!.map(tool => ('name' in tool ? tool.name : ''));
  for (const name of ['spawn_agent', 'send_to_thread', 'finish_thread', 'cancel_thread', 'end_thread', 'set_charter', 'get_event', 'view_file', 'threads_get', 'projects_list']) {
    assert.ok(tools.includes(name), name);
  }
  assert.ok(tools.some(name => name.startsWith('workspace_')));
  for (const name of ['system_request_restart', 'gmail_search', 'schedule_list']) {
    assert.ok(!tools.includes(name), name);
  }
  // The spawn prompt in the transcript, and the status: this thread, no children yet.
  const transcript = (first!.messages[0]!.content as Anthropic.TextBlockParam[])[0]!.text;
  assert.match(transcript, /"type":"thread\.started".*"input":"Carry the long task\."/);
  const status = String(first!.messages.at(-1)!.content);
  assert.match(status, new RegExp(`\\nthis thread: threadId=${threadId}\\nactive child threads: \\(none; up to 5 may be open\\)$`));
  // The ceiling the platform holds is the one the role names.
  assert.match(system, /At most 5 child threads can be open at once\./);
  assert.equal((await import('../src/capabilities/agent-catalog.ts')).openChildrenCeiling('orchestrator'), 5);

  // What it said is its message in its own thread.
  const said = await prisma.event.findFirst({ where: { threadId, type: 'agent.message' } });
  assert.equal(said?.agentName, 'orchestrator');

  // The sub-agent: an agent that also runs user-facing is a headless child of the orchestrator's thread, in the status of its next turn.
  const [child] = await listThreads(workspaceId, { status: 'active', parentId: threadId });
  assert.deepEqual([child?.agent, child?.headless, child?.turns, child?.title], ['manager', true, false, 'Look at the page']);

  const before = requests.length;
  const reply = await (await import('../src/core/append.ts')).appendEvent({
    type: 'thread.message', actor: 'agent', agentName: 'manager', workspaceId, threadId: child!.id, targetThreadId: threadId, payload: { text: 'The title is Example Domain.' },
  });
  assert.ok(reply.written);
  // The turn, to its end: its last write is the thread's `wait`.
  await until(async () => {
    const state = await prisma.event.findFirst({ where: { threadId, type: 'session.state', seq: { gt: reply.event.seq } }, orderBy: { seq: 'desc' } });

    return requests.length > before && !threadsWithActiveTurns().includes(threadId) && (state?.payload as { state?: string } | undefined)?.state === 'wait';
  }, 'the turn on the sub-agent’s reply');
  // The status of the next turn: the count against the ceiling, and what the child is doing — no run was started
  // for it here, so its session has named no state yet.
  assert.match(
    String(requests.at(-1)!.messages.at(-1)!.content),
    new RegExp(`\\nactive child threads \\(1 open of 5 allowed\\):\\n- threadId=${child!.id} agent=manager title="Look at the page" started=\\S+ state=starting$`),
  );
});

test('the response room of every agent on turns is one the Anthropic SDK sends without streaming', async () => {
  // The scripted client above stands in for the SDK's, which refuses a
  // request before sending it when its max_tokens could take over ten
  // minutes without streaming — the turn drivers do not stream.
  const { default: AnthropicClient } = await import('@anthropic-ai/sdk');
  const { getAgents, isTurnAgent } = await import('../src/capabilities/agent-catalog.ts');
  const { secretary } = await import('../src/coordinator/index.ts');
  const sdk = new AnthropicClient({ apiKey: 'not-used' });
  const rooms = [
    ['coordinator', secretary.turns.limits.maxOutputTokens] as const,
    ...getAgents().filter(isTurnAgent).map(agent => [agent.name, agent.turns.limits.maxOutputTokens] as const),
  ];

  assert.ok(rooms.some(([name]) => name === 'orchestrator'));

  for (const [name, maxOutputTokens] of rooms) {
    assert.doesNotThrow(() => sdk.calculateNonstreamingTimeout(maxOutputTokens), name);
  }

  assert.throws(() => sdk.calculateNonstreamingTimeout(32_000), /Streaming is required/);
});
