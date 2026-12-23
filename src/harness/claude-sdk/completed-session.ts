// What the session of a Claude thread came to by the thread's end — the
// `session` of thread.completed (src/core/event-types.ts). Taken by the one
// who completes the thread, after the last turn and before the session is
// closed:
//
// - the context window is asked of the live session, the way the journal
//   asks after every turn (the journal's own measurement of the last turn
//   races with the close of the session and mostly loses). A session that
//   does not answer in time leaves the newest measurement of the journal
//   (session.context) in its place — the window one turn earlier;
// - the automatic compactions are counted in the journal
//   (session.compaction), not in memory: a thread outlives the process that
//   started it.
//
// A count that cannot be read rejects: the caller then completes the thread
// without the `session` rather than with a number nobody counted.

import type { CompletedSession } from '../../core/event-types.ts';
import { countThreadEvents, getLastThreadEvent } from '../../core/events.ts';
import { getThreadContextUsage } from './context-usage.ts';

// How long the live session is waited for. The CLI answers in about 100 ms;
// a session that takes seconds is busy dying.
const MEASURE_TIMEOUT_MS = 3000;

type Context = CompletedSession['context'];

export type CompletedSessionDeps = {
  contextUsage?: typeof getThreadContextUsage;
  lastEvent?: typeof getLastThreadEvent;
  countEvents?: typeof countThreadEvents;
  timeoutMs?: number;
};

function contextOf(totalTokens: unknown, maxTokens: unknown): Context {
  if (typeof totalTokens !== 'number' || typeof maxTokens !== 'number' || !Number.isFinite(totalTokens) || !(maxTokens > 0)) {
    return null;
  }

  return { used: totalTokens, max: maxTokens };
}

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function measureCompletedSession(threadId: string, deps: CompletedSessionDeps = {}): Promise<CompletedSession> {
  const contextUsage = deps.contextUsage ?? getThreadContextUsage;
  const lastEvent = deps.lastEvent ?? getLastThreadEvent;
  const countEvents = deps.countEvents ?? countThreadEvents;

  const measured = async (): Promise<Context> => {
    try {
      const { totalTokens, maxTokens } = await within(contextUsage(threadId, { detail: 'summary' }), deps.timeoutMs ?? MEASURE_TIMEOUT_MS);

      return contextOf(totalTokens, maxTokens);
    } catch {
      return null;
    }
  };

  const journaled = async (): Promise<Context> => {
    try {
      const event = await lastEvent(threadId, 'session.context');

      return event ? contextOf(event.payload.totalTokens, event.payload.maxTokens) : null;
    } catch {
      return null;
    }
  };

  const [context, autoCompactions] = await Promise.all([
    measured().then(live => live ?? journaled()),
    countEvents(threadId, 'session.compaction', 'trigger', 'auto'),
  ]);

  return { context, autoCompactions };
}
