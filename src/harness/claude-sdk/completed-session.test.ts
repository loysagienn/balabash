// What a Claude thread's session came to by its end (completed-session.ts)
// over the stand's database: the context window is the live session's answer,
// or the journal's newest measurement when the session does not answer —
// rejects or stays silent; the automatic compactions are counted in the
// thread's own journal, the manual ones and other threads' left out.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { SDKControlGetContextUsageResponse } from '@anthropic-ai/claude-agent-sdk';
import { startStand } from '../../test-support/stand.ts';
import type { Stand } from '../../test-support/stand.ts';
import type { JsonObject } from '../../core/contract.ts';

let stand: Stand;
let appendEvent: typeof import('../../core/append.ts')['appendEvent'];
let measureCompletedSession: typeof import('./completed-session.ts')['measureCompletedSession'];

before(async () => {
  stand = await startStand();
  ({ appendEvent } = await import('../../core/append.ts'));
  ({ measureCompletedSession } = await import('./completed-session.ts'));
});

after(() => stand.stop());

async function startChild(): Promise<string> {
  const id = randomUUID();

  await appendEvent({ type: 'thread.started', actor: 'system', workspaceId: stand.workspaceId, threadId: id, targetThreadId: stand.mainThreadId, payload: { agent: 'engineer', input: 'go' } });

  return id;
}

async function journal(threadId: string, type: string, payload: JsonObject): Promise<void> {
  await appendEvent({ type, actor: 'agent', agentName: 'engineer', workspaceId: stand.workspaceId, threadId, payload });
}

function usage(totalTokens: number, maxTokens: number): SDKControlGetContextUsageResponse {
  return { totalTokens, maxTokens, percentage: (totalTokens / maxTokens) * 100 } as SDKControlGetContextUsageResponse;
}

const gone = async (): Promise<never> => {
  throw new Error('no live SDK session');
};

describe('measureCompletedSession', () => {
  test('the live session answers: its window, and the automatic compactions of this thread alone', async () => {
    const thread = await startChild();
    const other = await startChild();

    await journal(thread, 'session.context', { totalTokens: 250_000, maxTokens: 700_000, percentage: 35.7 });
    await journal(thread, 'session.compaction', { trigger: 'auto', preTokens: 690_000, postTokens: 40_000 });
    await journal(thread, 'session.compaction', { trigger: 'manual', preTokens: 300_000 });
    await journal(thread, 'session.compaction', { trigger: 'auto', preTokens: 688_000 });
    await journal(other, 'session.compaction', { trigger: 'auto', preTokens: 695_000 });

    assert.deepEqual(await measureCompletedSession(thread, { contextUsage: async () => usage(308_038, 700_000) }), {
      context: { used: 308_038, max: 700_000 },
      autoCompactions: 2,
    });
  });

  test('the session is gone: the newest measurement of the journal', async () => {
    const thread = await startChild();

    await journal(thread, 'session.context', { totalTokens: 100_000, maxTokens: 700_000, percentage: 14.3 });
    await journal(thread, 'session.context', { totalTokens: 250_000, maxTokens: 700_000, percentage: 35.7 });

    assert.deepEqual(await measureCompletedSession(thread, { contextUsage: gone }), {
      context: { used: 250_000, max: 700_000 },
      autoCompactions: 0,
    });
  });

  test('the session stays silent: the journal after the wait', async () => {
    const thread = await startChild();

    await journal(thread, 'session.context', { totalTokens: 250_000, maxTokens: 700_000, percentage: 35.7 });

    assert.deepEqual(await measureCompletedSession(thread, { contextUsage: () => new Promise(() => {}), timeoutMs: 20 }), {
      context: { used: 250_000, max: 700_000 },
      autoCompactions: 0,
    });
  });

  test('never measured: no window, the count stays', async () => {
    const thread = await startChild();

    await journal(thread, 'session.compaction', { trigger: 'auto', preTokens: 690_000 });

    assert.deepEqual(await measureCompletedSession(thread, { contextUsage: gone }), { context: null, autoCompactions: 1 });
  });

  test('a count that cannot be read rejects', async () => {
    const thread = await startChild();

    await assert.rejects(
      measureCompletedSession(thread, {
        contextUsage: async () => usage(308_038, 700_000),
        countEvents: async () => {
          throw new Error('the database is away');
        },
      }),
      /the database is away/,
    );
  });
});
