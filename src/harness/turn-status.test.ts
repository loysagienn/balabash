// The open child threads of a status block (turn-status.ts) over the stand:
// the state of each child is the newest session.state its thread wrote and
// the moment it was written; a thread that named none is starting; the block
// counts the open threads against the ceiling.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';

let stand: Stand;

before(async () => {
  stand = await startStand();
});

after(async () => {
  await stand.stop();
});

test('the block names what every open child is doing and counts them against the ceiling', async () => {
  const { appendEvent } = await import('../core/append.ts');
  const { listThreads, startThread } = await import('../core/threads.ts');
  const { openChildThreadLines, readChildStates } = await import('./turn-status.ts');
  const { workspaceId, mainThreadId } = stand;

  const parent = await startThread({ workspaceId, parentThreadId: mainThreadId, agent: 'orchestrator', title: 'A long task', actor: 'agent', agentName: 'coordinator', turns: true });
  const read = async () => {
    const children = await listThreads(workspaceId, { status: 'active', parentId: parent.id });

    return openChildThreadLines(children, await readChildStates(children), 5);
  };

  assert.deepEqual(await read(), ['active child threads: (none; up to 5 may be open)']);

  const start = (agent: string, title: string, extra: { remote?: boolean } = {}) =>
    startThread({ workspaceId, parentThreadId: parent.id, agent, title, headless: true, actor: 'agent', agentName: 'orchestrator', ...extra });
  // The states a thread wrote, in order; the moment of the last one.
  const says = async (threadId: string, agentName: string, ...states: string[]): Promise<string> => {
    let at = '';

    for (const state of states) {
      const result = await appendEvent({ type: 'session.state', actor: 'agent', agentName, workspaceId, threadId, payload: { state } });

      assert.ok(result.written);
      at = result.event.createdAt.toISOString();
    }

    return at;
  };

  const starting = await start('manager', 'Not yet at work');
  const working = await start('codex', 'At work');
  const idle = await start('manager', 'Between "turns"');
  const asking = await start('designer', 'Asks');
  const paused = await start('fake_agent', 'Asleep', { remote: true });

  await says(working.id, 'codex', 'run', 'wait', 'run');
  const idleSince = await says(idle.id, 'manager', 'run', 'wait');
  const askingSince = await says(asking.id, 'designer', 'run', 'act');
  const pausedSince = await says(paused.id, 'fake_agent', 'wait', 'paused');
  // A state of a thread that is not a child of this one is not read.
  await says(parent.id, 'orchestrator', 'run');

  const line = (thread: { id: string; agent: string; title: string | null; createdAt: Date }, state: string) =>
    `- threadId=${thread.id} agent=${thread.agent} title=${JSON.stringify(thread.title)} started=${thread.createdAt.toISOString()} state=${state}`;

  assert.deepEqual(await read(), [
    'active child threads (5 open of 5 allowed):',
    line(starting, 'starting'),
    line(working, 'working'),
    line(idle, `idle since ${idleSince}`),
    line(asking, `needs an action since ${askingSince}`),
    line(paused, `paused since ${pausedSince} (a message wakes it)`),
  ]);

  // A thread that ended is not open: it leaves the list and the count.
  const ended = await appendEvent({ type: 'thread.cancelled', actor: 'system', workspaceId, threadId: idle.id, payload: { reason: 'test' } });

  assert.ok(ended.written);
  assert.deepEqual((await read()).slice(0, 2), ['active child threads (4 open of 5 allowed):', line(starting, 'starting')]);
  assert.equal((await read()).length, 5);
});
