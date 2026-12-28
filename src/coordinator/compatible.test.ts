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
  const { createCoordinatorRun } = await import('./index.ts');
  const { hasActiveTurns } = await import('../harness/turn-run.ts');
  const { appendEvent } = await import('../core/append.ts');
  const { getTranscript } = await import('../core/events.ts');
  const { ingestFile } = await import('../files/index.ts');
  const { mainThreadId: threadId, workspaceId } = stand;
  const file = await ingestFile({ workspaceId, body: 'file content only on this turn', contentType: 'text/plain', originalFilename: 'test.txt', scope: 'web' });
  const call = (call_id: string, name: string, args: object = {}) =>
    ({ type: 'function_call', call_id, name, arguments: JSON.stringify(args) });
  const responses = [
    [call('send', 'send_message', { text: 'Hello' })],
    [call('root', 'describe', { name: 'send_message' })],
    [call('node', 'describe', { name: 'projects' })],
    [call('hidden', 'describe', { name: 'end_thread' })],
    [call('list-schema', 'describe', { name: 'projects_list' }), call('get-schema', 'describe', { name: 'projects_get' })],
    [call('list', 'projects_list')],
    [call('duplicate', 'describe', { name: 'projects_list' })],
    [call('view', 'view_file', { file: file.id })],
    [call('denied', 'end_thread')],
    [call('legacy', 'call', { name: 'do_nothing' })],
    [call('end', 'do_nothing')],
    // A fresh turn has no nested schemas. Discovery is optional, authorization and validation still apply.
    [call('known', 'projects_list')],
    [call('invalid', 'projects_get')],
    [call('reopen', 'describe', { name: 'projects_list' })],
    [call('program', 'run_program', { code: 'return await call("projects_list", {})' })],
    [call('done', 'do_nothing')],
  ];
  const requests: ResponseCreateParamsNonStreaming[] = [];
  const run = createCoordinatorRun({ threadId, workspaceId }, {
    client: { responses: { create: async request => {
      const i = requests.length;
      requests.push(request);
      return { id: 'r' + i, output: responses[i]! } as Response;
    } } },
  });
  async function wake() {
    const result = await appendEvent({ workspaceId, threadId, type: 'user.message', actor: 'user', payload: { text: 'Check projects' } });
    assert.ok(result.written);
    run.accept(result.event);
    await t.waitFor(() => assert.equal(hasActiveTurns(), false), { timeout: 10_000 });
  }
  // The stateless driver echoes all earlier outputs within a turn.
  function output(id: string) {
    for (const request of requests) {
      assert.ok(Array.isArray(request.input));
      for (const item of request.input) {
        if (item.type === 'function_call_output' && item.call_id === id) {
          assert.ok(typeof item.output === 'string');
          return item.output;
        }
      }
    }
    assert.fail('Missing function output for ' + id);
  }
  await wake();
  const secondTurn = requests.length;
  await wake();
  assert.equal(requests.length, responses.length);
  function requestFor(id: string) {
    const index = responses.findIndex(batch => batch.some(item => item.call_id === id));
    return requests[index]!;
  }
  const head = requests[0]!;
  const names = (request: ResponseCreateParamsNonStreaming) => request.tools!.map(tool => {
    assert.equal(tool.type, 'function');
    return tool.name;
  });
  const initial = names(head);
  const { coordinator } = await import('../../agents/access.ts');
  const { catalogContext } = await import('../harness/catalog-context.ts');
  const { grantedChildren } = await import('../catalog/index.ts');
  const { grant } = await catalogContext(coordinator, workspaceId, threadId);
  const roots = grantedChildren(grant, grant.catalog.root).filter(child => child.kind === 'capability');
  assert.deepEqual(initial, ['describe', 'run_program', ...roots.map(child => child.fullName), 'do_nothing']);
  assert.ok(initial.includes('spawn_agent') && !initial.includes('end_thread') && !initial.includes('call'));
  const send = head.tools!.find(tool => tool.type === 'function' && tool.name === 'send_message');
  assert.ok(send?.type === 'function');
  assert.deepEqual(Object.keys(send.parameters!.properties as object), ['text', 'files']);
  assert.match(send.description!, /at least one of: text, files/);
  assert.match(head.instructions!, /Call available functions directly/);
  assert.doesNotMatch(head.instructions!, /through `call` by its full name/);
  assert.match(head.instructions!, /send_message with .*"text"/);
  assert.match(head.instructions!, /do_nothing with \{\}/);
  assert.match(head.instructions!, /you can call it directly/);
  for (const request of requests) {
    assert.equal(request.previous_response_id, undefined);
    assert.equal(request.prompt_cache_key, undefined);
    assert.equal(request.prompt_cache_options, undefined);
    assert.ok(Array.isArray(request.input) && request.input.every(item => item.type !== 'additional_tools'));
  }
  assert.deepEqual(names(requestFor('list-schema')), initial); // root, node and denied lookups added nothing
  const opened = [...initial, 'projects_list', 'projects_get'];
  assert.deepEqual(names(requestFor('list')), opened); // two describes in one response
  assert.deepEqual(names(requestFor('end')), opened); // no duplicate
  const get = requestFor('list').tools!.find(tool => tool.type === 'function' && tool.name === 'projects_get');
  assert.ok(get?.type === 'function');
  assert.deepEqual(get.parameters!.required, ['project']);
  assert.match(output('node'), /Match a conversation to a project/);
  assert.equal(JSON.parse(output('hidden')).kind, 'not_found');
  assert.match(output('list-schema'), /type Project =/);
  assert.match(output('get-schema'), /Returns: Project/);
  assert.match(output('view'), /file content only on this turn/);
  assert.equal(JSON.parse(output('denied')).kind, 'unknown_capability');
  assert.equal(JSON.parse(output('legacy')).kind, 'unknown_capability');
  assert.equal(requests[secondTurn], requestFor('known'));
  assert.deepEqual(names(requestFor('known')), initial);
  const nextInput = JSON.stringify(requestFor('known').input);
  assert.doesNotMatch(nextInput, /file content only on this turn|projects_list\(input:|type Project =/);
  assert.match(nextInput, /projects_list/);
  assert.equal(output('known'), output('list'));
  const invalid = JSON.parse(output('invalid'));
  assert.equal(invalid.kind, 'invalid_input');
  assert.match(invalid.message, /projects_get\(input:.*project: string/s);
  assert.deepEqual(names(requestFor('reopen')), initial);
  assert.match(output('reopen'), /Match a conversation to a project/);
  assert.deepEqual(names(requestFor('program')), [...initial, 'projects_list']);
  assert.equal(output('program'), output('list'));
  const events = await getTranscript(threadId, { last: 100 });
  const trace = events.filter(event => event.type.startsWith('tool.call.'));
  const entries = (id: string) => trace.filter(event => event.payload.callId === id);
  assert.equal(events.filter(event => event.type === 'agent.message').length, 1);
  assert.deepEqual(entries('send')[0]!.payload.input, { text: 'Hello' });
  assert.deepEqual(entries('list').map(event => [event.type, event.payload.functionName]), [
    ['tool.call.started', 'projects_list'], ['tool.call.completed', 'projects_list'],
  ]);
  assert.deepEqual(JSON.parse(output('list')), entries('list')[1]!.payload.value);
  assert.deepEqual(entries('view')[0]!.payload.input, { file: file.id });
  assert.doesNotMatch(JSON.stringify(entries('view')[1]!.payload), /file content only on this turn/);
  assert.deepEqual(entries('denied').map(event => [event.type, event.payload.functionName]), [
    ['tool.call.started', 'end_thread'], ['tool.call.failed', 'end_thread'],
  ]);
  assert.deepEqual([...entries('end'), ...entries('done')], []);
  assert.deepEqual(events.filter(event => event.type === 'system.exception'), []);
});
