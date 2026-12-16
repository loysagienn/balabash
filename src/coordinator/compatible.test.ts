// Exercise the configured stateless port, including the model's second wake.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Response, ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses';
import { startStand } from '../test-support/stand.ts';

test('compatible Responses offers root functions and adds described capabilities to tools for this turn', async t => {
  const stand = await startStand();
  t.after(() => stand.stop());
  process.env.LLM_BACKEND = 'openai-compatible';
  process.env.MAIN_OPENAI_MODEL = 'stand-model';
  const { loadAgents } = await import('../capabilities/agent-catalog.ts');
  loadAgents();
  const { createCoordinatorRun, hasActiveCoordinatorTurns } = await import('./index.ts');
  const { appendEvent } = await import('../core/append.ts');
  const { getTranscript } = await import('../core/events.ts');
  const { ingestFile } = await import('../files/index.ts');
  const { mainThreadId: threadId, workspaceId } = stand;
  const file = await ingestFile({ workspaceId, body: 'file content only on this turn', contentType: 'text/plain', originalFilename: 'test.txt', scope: 'web' });
  const calls = [
    ['send_message', { text: 'Hello' }],
    ['describe', { name: 'send_message' }], // already in tools
    ['describe', { name: 'projects' }], // node
    ['describe', { name: 'end_thread' }], // outside the grant
    ['describe', { name: 'projects_list' }],
    ['projects_list', {}],
    ['describe', { name: 'projects_list' }], // duplicate
    ['describe', { name: 'projects_get' }],
    ['view_file', { file: file.id }],
    ['end_thread', {}],
    ['call', { name: 'do_nothing' }], // removed envelope cannot end a turn
    ['do_nothing', {}],
    ['describe', { name: 'projects_list' }], // reopen after a fresh wake
    ['projects_list', {}],
    ['run_program', { code: 'return await call("projects_list", {})' }],
    ['do_nothing', {}],
  ] as const;
  const requests: ResponseCreateParamsNonStreaming[] = [];
  const run = createCoordinatorRun({ threadId, workspaceId }, {
    client: { responses: { create: async request => {
      const i = requests.length;
      requests.push(request);
      const [name, input] = calls[i]!;
      return { id: 'r' + i, output: [{ type: 'function_call', name, arguments: JSON.stringify(input), call_id: 'c' + i }] } as Response;
    } } },
  });
  async function wake() {
    const result = await appendEvent({ workspaceId, threadId, type: 'user.message', actor: 'user', payload: { text: 'Check projects' } });
    assert.ok(result.written);
    run.accept(result.event);
    await t.waitFor(() => assert.equal(hasActiveCoordinatorTurns(), false), { timeout: 10_000 });
  }
  function output(i: number) {
    const input = requests[i]!.input;
    assert.ok(Array.isArray(input));
    const last = input.at(-1);
    assert.ok(last?.type === 'function_call_output' && typeof last.output === 'string');
    return last.output;
  }
  await wake();
  await wake();
  assert.equal(requests.length, calls.length);
  const head = requests[0]!;
  const names = (i: number) => requests[i]!.tools!.map(tool => {
    assert.equal(tool.type, 'function');
    return tool.name;
  });
  const initial = names(0);
  assert.deepEqual(initial, [
    'describe', 'run_program', 'export_file', 'import_file', 'view_file', 'send_message',
    'spawn_agent', 'send_to_thread', 'finish_thread', 'cancel_thread', 'fetch_thread_file', 'get_event', 'do_nothing',
  ]);
  const send = head.tools!.find(tool => tool.type === 'function' && tool.name === 'send_message');
  assert.ok(send?.type === 'function');
  assert.deepEqual(Object.keys(send.parameters!.properties as object), ['text', 'files']);
  assert.match(send.description!, /at least one of: text, files/);
  assert.match(head.instructions!, /Call available functions directly/);
  assert.doesNotMatch(head.instructions!, /through `call` by its full name/);
  for (const [i, request] of requests.entries()) {
    const expected: string[] = [...initial];
    if ((i >= 5 && i <= 11) || i >= 13) expected.push('projects_list');
    if (i >= 8 && i <= 11) expected.push('projects_get');
    assert.deepEqual(names(i), expected, 'request ' + i);
    assert.equal(request.previous_response_id, undefined);
    assert.equal(request.prompt_cache_key, undefined);
    assert.equal(request.prompt_cache_options, undefined);
    assert.ok(Array.isArray(request.input) && request.input.every(item => item.type !== 'additional_tools'));
  }
  const get = requests[8]!.tools!.at(-1);
  assert.ok(get?.type === 'function');
  assert.deepEqual(get.parameters!.required, ['project']);
  assert.match(output(3), /Match a conversation to a project/);
  assert.equal(JSON.parse(output(4)).kind, 'not_found');
  assert.match(output(5), /type Project =/);
  assert.match(output(9), /file content only on this turn/);
  assert.equal(JSON.parse(output(10)).kind, 'unknown_capability');
  assert.equal(JSON.parse(output(11)).kind, 'unknown_capability');
  const nextInput = JSON.stringify(requests[12]!.input);
  assert.doesNotMatch(nextInput, /file content only on this turn|projects_list\(input:|type Project =/);
  assert.match(nextInput, /projects_list/);
  assert.match(output(13), /Match a conversation to a project/); // fresh parent guide
  assert.equal(output(14), output(6));
  assert.equal(output(15), output(6)); // programs still have their own call(name, input)
  const events = await getTranscript(threadId, { last: 100 });
  const trace = events.filter(event => event.type.startsWith('tool.call.'));
  const entries = (id: string) => trace.filter(event => event.payload.callId === id);
  assert.equal(events.filter(event => event.type === 'agent.message').length, 1);
  assert.deepEqual(entries('c0')[0]!.payload.input, { text: 'Hello' });
  assert.deepEqual(entries('c5').map(event => [event.type, event.payload.functionName]), [
    ['tool.call.started', 'projects_list'], ['tool.call.completed', 'projects_list'],
  ]);
  assert.deepEqual(JSON.parse(output(6)), entries('c5')[1]!.payload.value);
  assert.deepEqual(entries('c8')[0]!.payload.input, { file: file.id });
  assert.doesNotMatch(JSON.stringify(entries('c8')[1]!.payload), /file content only on this turn/);
  assert.deepEqual([...entries('c11'), ...entries('c15')], []);
  assert.deepEqual(events.filter(event => event.type === 'system.exception'), []);
});
