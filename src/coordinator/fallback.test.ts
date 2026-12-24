// The fallback model of the stateless port (MAIN_OPENAI_FALLBACK_MODEL): a
// turn the server could not serve on the coordinator model is journaled as
// a system.exception naming both models and retried once on the fallback; a
// failure of another kind, or of the fallback itself, is retried on nothing;
// the next turn starts on the coordinator model again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APIConnectionError, APIError } from 'openai';
import type { Response, ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses';
import { startStand } from '../test-support/stand.ts';

const MAIN = 'main-model';
const FALLBACK = 'fallback-model';

test('a turn the server cannot serve on the coordinator model is retried on the fallback model', async t => {
  const stand = await startStand();
  t.after(() => stand.stop());
  process.env.LLM_BACKEND = 'openai-compatible';
  process.env.MAIN_OPENAI_MODEL = MAIN;
  process.env.MAIN_OPENAI_FALLBACK_MODEL = FALLBACK;
  const { createCoordinatorRun } = await import('./index.ts');
  const { hasActiveTurns } = await import('../harness/turn-run.ts');
  const { appendEvent } = await import('../core/append.ts');
  const { getTranscript } = await import('../core/events.ts');
  const { mainThreadId: threadId, workspaceId } = stand;

  // What each model answers with: nothing — it ends the turn — or an error.
  let failing: Record<string, Error> = {};
  const requested: string[] = [];
  const transcripts: string[] = [];
  const run = createCoordinatorRun({ threadId, workspaceId }, {
    client: { responses: { create: async (request: ResponseCreateParamsNonStreaming) => {
      const model = request.model!;
      requested.push(model);
      transcripts.push(JSON.stringify(request.input));
      if (failing[model]) throw failing[model];
      return { id: 'r' + requested.length, output: [{ type: 'function_call', name: 'do_nothing', arguments: '{}', call_id: 'c' + requested.length }] } as Response;
    } } },
  });
  const unavailable = () => APIError.generate(500, { error: { message: 'Cannot connect to host' } }, undefined, new Headers());

  // One wake; returns the models asked and the exceptions journaled by it.
  async function wake(text: string) {
    const from = requested.length;
    const result = await appendEvent({ workspaceId, threadId, type: 'user.message', actor: 'user', payload: { text } });
    assert.ok(result.written);
    run.accept(result.event);
    await t.waitFor(() => assert.equal(hasActiveTurns(), false), { timeout: 10_000 });
    const events = await getTranscript(threadId, { last: 100 });
    const exceptions = events.filter(event => event.type === 'system.exception' && event.seq > result.event.seq).map(event => event.payload);
    return { models: requested.slice(from), exceptions };
  }

  failing = { [MAIN]: unavailable() };
  const retried = await wake('first');
  assert.deepEqual(retried.models, [MAIN, FALLBACK]);
  assert.deepEqual(retried.exceptions, [{ scope: 'coordinator-turn', error: '500 Cannot connect to host', model: MAIN, fallbackModel: FALLBACK }]);
  // The retry is a turn over a fresh snapshot: the failure is in front of the fallback model.
  assert.doesNotMatch(transcripts[0]!, /Cannot connect to host/);
  assert.match(transcripts[1]!, /Cannot connect to host/);

  failing = { [MAIN]: new APIConnectionError({ message: 'Connection error.' }), [FALLBACK]: unavailable() };
  const both = await wake('second');
  assert.deepEqual(both.models, [MAIN, FALLBACK]);
  assert.deepEqual(both.exceptions.map(payload => [payload.model, payload.fallbackModel]), [[MAIN, FALLBACK], [FALLBACK, undefined]]);

  // A request the server refuses and a turn the model did not end are no reason to change the model.
  failing = { [MAIN]: APIError.generate(400, { error: { message: 'Unexpected message role.' } }, undefined, new Headers()) };
  const refused = await wake('third');
  assert.deepEqual(refused.models, [MAIN]);
  assert.deepEqual(refused.exceptions.map(payload => [payload.model, payload.fallbackModel]), [[MAIN, undefined]]);

  failing = { [MAIN]: new Error('turn did not end within 16 iterations (the model never called do_nothing)') };
  const unended = await wake('fourth');
  assert.deepEqual(unended.models, [MAIN]);
  assert.equal(unended.exceptions.length, 1);

  failing = {};
  const recovered = await wake('fifth');
  assert.deepEqual(recovered.models, [MAIN]);
  assert.deepEqual(recovered.exceptions, []);
});
