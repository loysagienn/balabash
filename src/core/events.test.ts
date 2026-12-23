// The reads of a thread's events over the stand's database (src/test-support/
// stand.ts): the two sides of a thread — authored in it, addressed to it —
// come as one sequence in seq order, a page is cut from the right end of
// that sequence whichever side its events are on, the pages meet without a
// gap or a repeat, and the quiet time of the log is the age of its newest
// event.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';

let stand: Stand;
let appendEvent: typeof import('./append.ts')['appendEvent'];
let getTranscript: typeof import('./events.ts')['getTranscript'];
let listThreadEvents: typeof import('./events.ts')['listThreadEvents'];
let getLogQuietSeconds: typeof import('./events.ts')['getLogQuietSeconds'];
let listInboundEvents: typeof import('../remote/store.ts')['listInboundEvents'];

before(async () => {
  stand = await startStand();
  ({ appendEvent } = await import('./append.ts'));
  ({ getTranscript, listThreadEvents, getLogQuietSeconds } = await import('./events.ts'));
  ({ listInboundEvents } = await import('../remote/store.ts'));
});

after(() => stand.stop());

async function written(input: Parameters<typeof appendEvent>[0]): Promise<bigint> {
  const result = await appendEvent(input);

  assert.ok(result.written, `${input.type} not written`);

  return result.event.seq;
}

// A child of the main thread and, in the order written, the seqs of an
// interleaved history: what the child authored (its own messages, a tool
// call, its session journal) and what the parent addressed to it.
async function history() {
  const workspaceId = stand.workspaceId;
  const child = randomUUID();
  const other = randomUUID();
  const authored = (type: string, payload = {}) => written({ type, actor: 'agent', agentName: 'engineer', workspaceId, threadId: child, payload });
  const addressed = (text: string) => written({ type: 'thread.message', actor: 'agent', agentName: 'coordinator', workspaceId, threadId: stand.mainThreadId, targetThreadId: child, payload: { text } });

  const started = await written({ type: 'thread.started', actor: 'system', workspaceId, threadId: child, targetThreadId: stand.mainThreadId, payload: { agent: 'engineer', title: 'history' } });
  // Another thread writes in between: none of it is the child's.
  await written({ type: 'thread.started', actor: 'system', workspaceId, threadId: other, targetThreadId: stand.mainThreadId, payload: { agent: 'engineer', title: 'other' } });
  const told1 = await addressed('first');
  const said1 = await authored('agent.message', { content: [{ type: 'text', text: 'one' }] });
  const journal = await authored('session.state', { state: 'run' });
  await written({ type: 'agent.message', actor: 'agent', agentName: 'engineer', workspaceId, threadId: other, payload: { content: [{ type: 'text', text: 'elsewhere' }] } });
  const told2 = await addressed('second');
  const told3 = await addressed('third');
  const asked = await written({ type: 'user.message', actor: 'user', workspaceId, threadId: child, payload: { text: 'hello', source: 'web' } });
  const said2 = await authored('agent.message', { content: [{ type: 'text', text: 'two' }] });

  return { child, started, told1, said1, journal, told2, told3, asked, said2 };
}

const seqs = (events: Array<{ seq: bigint }>) => events.map(event => event.seq);

describe('the events of a thread', () => {
  test('the feed is both sides in seq order, newest first, and its pages meet', async () => {
    const h = await history();
    const all = [h.said2, h.asked, h.told3, h.told2, h.journal, h.said1, h.told1, h.started];

    assert.deepEqual(seqs(await listThreadEvents(h.child)), all);

    // A page takes the newest events of the union, not of one side.
    const first = await listThreadEvents(h.child, { limit: 3 });

    assert.deepEqual(seqs(first), all.slice(0, 3));

    const second = await listThreadEvents(h.child, { limit: 3, beforeSeq: first.at(-1)!.seq });

    assert.deepEqual(seqs(second), all.slice(3, 6));
    assert.deepEqual(seqs(await listThreadEvents(h.child, { limit: 3, beforeSeq: second.at(-1)!.seq })), all.slice(6));

    // The live tail: after a seq, oldest first.
    assert.deepEqual(seqs(await listThreadEvents(h.child, { afterSeq: h.journal, limit: 3 })), [h.told2, h.told3, h.asked]);

    // Types narrow both sides.
    assert.deepEqual(seqs(await listThreadEvents(h.child, { types: ['agent.message', 'thread.message'], limit: 4 })), [h.said2, h.told3, h.told2, h.said1]);
  });

  test('the transcript is the same union without the session journal', async () => {
    const h = await history();
    const all = [h.started, h.told1, h.said1, h.told2, h.told3, h.asked, h.said2];

    assert.deepEqual(seqs(await getTranscript(h.child)), all);
    assert.deepEqual(seqs(await getTranscript(h.child, { limit: 3 })), all.slice(0, 3));
    // The newest ones, still oldest first.
    assert.deepEqual(seqs(await getTranscript(h.child, { last: 4 })), all.slice(-4));
    assert.deepEqual(seqs(await getTranscript(h.child, { last: 2, beforeSeq: h.told3 })), [h.said1, h.told2]);
    assert.deepEqual(seqs(await getTranscript(h.child, { afterSeq: h.told2 })), [h.told3, h.asked, h.said2]);
    assert.deepEqual(await getTranscript(randomUUID()), []);
  });

  test('the inbound events of a remote thread are the owner\'s messages in it and the commands addressed to it', async () => {
    const h = await history();

    assert.deepEqual(seqs(await listInboundEvents(h.child, 0n, 10)), [h.told1, h.told2, h.told3, h.asked]);
    assert.deepEqual(seqs(await listInboundEvents(h.child, h.told1, 2)), [h.told2, h.told3]);
    assert.deepEqual(seqs(await listInboundEvents(h.child, h.asked, 10)), []);
  });
});

describe('the quiet time of the log', () => {
  test('is the age of the newest event', async () => {
    await written({ type: 'user.message', actor: 'user', workspaceId: stand.workspaceId, threadId: stand.mainThreadId, payload: { text: 'now', source: 'web' } });

    const quiet = await getLogQuietSeconds();

    assert.ok(quiet !== null && quiet >= 0 && quiet < 5, `quiet seconds: ${quiet}`);
  });
});
