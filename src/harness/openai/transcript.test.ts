// The coordinator's transcript: its own one-hop commands (finish, pause,
// decide — like cancel) render with the child they address, so the model
// sees which thread it already asked and waits instead of asking again. A
// child's completion carries its summary alone: the note the child left for
// the developers (`friction`) stays in the log.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildTranscript } from './transcript.ts';

const at = '2026-10-14T12:00:00.000Z';

describe('buildTranscript — the one-hop commands', () => {
  test('finish, pause and decide name the child thread they address', () => {
    const { text } = buildTranscript([
      { seq: 1, type: 'thread.finish', actor: 'agent', agentName: 'coordinator', threadId: 'main', targetThreadId: 'child-1', payload: { reason: 'finished_by_coordinator' }, createdAt: at },
      { seq: 2, type: 'thread.pause', actor: 'user', agentName: null, threadId: 'main', targetThreadId: 'child-2', payload: { identity: { username: 'operator' }, source: 'web' }, createdAt: at },
      { seq: 3, type: 'thread.decide', actor: 'user', agentName: null, threadId: 'main', targetThreadId: 'child-3', payload: { askId: 'a1', decision: 'allow', source: 'web' }, createdAt: at },
    ]);
    // The time markers are the transcript's own; the commands are what is asked.
    const lines = text
      .split('\n')
      .filter(line => line.startsWith('{'))
      .map(line => JSON.parse(line) as Record<string, unknown>)
      .filter(line => line.type !== 'system.time');

    assert.deepEqual(
      lines.map(line => [line.type, line.targetThreadId, line.reason ?? null, line.askId ?? null, line.decision ?? null]),
      [
        ['thread.finish', 'child-1', 'finished_by_coordinator', null, null],
        ['thread.pause', 'child-2', null, null, null],
        ['thread.decide', 'child-3', null, 'a1', 'allow'],
      ],
    );
  });
});

test('a restart request from the former schema reads like a current request', () => {
  const request = { seq: 1, type: 'system.restart.requested', actor: 'system', agentName: null, threadId: 'main', targetThreadId: null, createdAt: at };
  const payload = { reason: 'Rebuilt the app.', requestedBy: 'engineer' };

  assert.deepEqual(buildTranscript([{ ...request, payload: { ...payload, force: true } }]), buildTranscript([{ ...request, payload }]));
});

test("a child's completion reaches the coordinator with its summary, without its note to the developers", () => {
  const { text } = buildTranscript([
    {
      seq: 1,
      type: 'thread.completed',
      actor: 'agent',
      agentName: 'engineer',
      threadId: 'child-1',
      targetThreadId: 'main',
      payload: { summary: { text: 'It is built.' }, title: 'Thing built', description: 'Built the thing.', friction: 'The build tool is not on the host.' },
      createdAt: at,
    },
  ]);
  const completed = text
    .split('\n')
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line) as Record<string, unknown>)
    .find(line => line.type === 'thread.completed')!;

  assert.deepEqual(completed.summary, { text: 'It is built.' });
  assert.ok(!text.includes('friction') && !text.includes('The build tool'));
  assert.ok(!('session' in completed));
});

test("a Claude child's completion tells what its session came to, in one line", () => {
  const line = (session: unknown): unknown => {
    const { text } = buildTranscript([
      { seq: 1, type: 'thread.completed', actor: 'agent', agentName: 'engineer', threadId: 'child-1', targetThreadId: 'main', payload: { summary: { text: 'It is built.' }, session }, createdAt: at },
    ]);

    return text
      .split('\n')
      .filter(row => row.startsWith('{'))
      .map(row => JSON.parse(row) as Record<string, unknown>)
      .find(row => row.type === 'thread.completed')!.session;
  };

  assert.equal(line({ context: { used: 308_038, max: 700_000 }, autoCompactions: 2 }), 'context 308k/700k (44%), auto-compactions: 2');
  assert.equal(line({ context: { used: 850, max: 700_000 }, autoCompactions: 0 }), 'context 850/700k (0%), auto-compactions: 0');
  assert.equal(line({ context: null, autoCompactions: 1 }), 'auto-compactions: 1');
  assert.equal(line({ context: { used: 308_038, max: 700_000 } }), undefined);
});

test('the text of a charter stays out of the transcript: its write and the call that made it show the length', () => {
  const charter = 'Goal: ship the thing. '.repeat(40);
  const { text } = buildTranscript([
    { seq: 1, type: 'tool.call.started', actor: 'agent', agentName: 'orchestrator', threadId: 't', targetThreadId: null, payload: { callId: 'c1', functionName: 'set_charter', input: { text: charter } }, createdAt: at },
    { seq: 2, type: 'thread.charter', actor: 'agent', agentName: 'orchestrator', threadId: 't', targetThreadId: null, payload: { text: charter }, createdAt: at },
    { seq: 3, type: 'tool.call.completed', actor: 'agent', agentName: 'orchestrator', threadId: 't', targetThreadId: null, payload: { callId: 'c1', functionName: 'set_charter', value: null }, createdAt: at },
    // Another call keeps its input, and so does a set_charter whose input is not the one the capability takes.
    { seq: 4, type: 'tool.call.started', actor: 'agent', agentName: 'orchestrator', threadId: 't', targetThreadId: null, payload: { callId: 'c2', functionName: 'send_message', input: { text: 'Written.' } }, createdAt: at },
    { seq: 5, type: 'tool.call.started', actor: 'agent', agentName: 'orchestrator', threadId: 't', targetThreadId: null, payload: { callId: 'c3', functionName: 'set_charter', input: { body: 'x' } }, createdAt: at },
  ], { self: 'orchestrator' });
  const lines = text.split('\n').map(line => JSON.parse(line) as Record<string, unknown>).filter(line => line.type !== 'system.time');

  assert.ok(!text.includes('ship the thing'));
  assert.deepEqual(lines, [
    { seq: 1, type: 'tool.call.started', functionName: 'set_charter', input: { chars: charter.length } },
    { seq: 2, type: 'thread.charter', chars: charter.length, note: 'the charter was written here; the one in force stands in your instructions' },
    { seq: 3, type: 'tool.call.completed', functionName: 'set_charter', value: null },
    { seq: 4, type: 'tool.call.started', functionName: 'send_message', input: { text: 'Written.' } },
    { seq: 5, type: 'tool.call.started', functionName: 'set_charter', input: { body: 'x' } },
  ]);
});
