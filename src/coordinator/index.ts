// The coordinator: the agent of the workspace's main thread (§7). Implements
// the run contract statically, inside src/ — dynamic agents cannot replace
// it. Wake cadence is coalescing, the v1 pattern: an inbox event is only a
// wake signal, each turn is built from a fresh transcript snapshot, so any
// number of pending wakes collapse into one turn.

import type { Event, Thread } from '../core/contract.ts';
import { appendEvent } from '../core/append.ts';
import { getLastThreadEvent, getTranscript } from '../core/events.ts';
import { SYSTEM_EXCEPTION } from '../core/envelope.ts';
import { listMainThreads, listThreads } from '../core/threads.ts';
import { prisma } from '../db/client.ts';
import { Prisma } from '../../prisma-generated/client.ts';
import { config } from '../config/index.ts';
import { listProjects } from '../projects/store.ts';
import type { ProjectModel } from '../projects/store.ts';
import { getFailingConsumers } from '../core/consumers.ts';
import { getPendingRestart } from '../runtime/restart.ts';
import { buildTurnPrompt, buildKeepalivePrompt, catalogOpenings, markPromptStateWarm } from '../harness/openai/prompt-builder.ts';
import { getLlmBackend } from '../harness/openai/backend.ts';
import { isModelUnavailable } from '../harness/openai/turn.ts';
import { getTurnDriver, type TurnClients } from '../harness/turn-driver.ts';
import { createJournalWriter } from '../harness/session-journal.ts';
import type { JournalWriter } from '../harness/session-journal.ts';
import { sessionStateFrom } from '../projections/session.ts';
import type { SessionState } from '../projections/session.ts';
import { coordinatorPort } from './port.ts';
import { deliverThreadMessage } from '../tree/thread-verbs.ts';

// Raw snapshot window, taken with a margin: the transcript builder selects
// from it by char budget, so the effective depth per event class differs.
const HISTORY_LIMIT = 400;

// Prompt-cache keep-alive: after a turn, the thread's cached prefix is
// refreshed with a prewarm ping every keepaliveIntervalMs() (the backend's
// cache TTL — 30 minutes on OpenAI, 1 hour on Anthropic — minus a margin
// for scheduling jitter and the request itself) for as long as
// config.coordinatorCacheKeepaliveWindowMs since the last turn. A ping on a
// warm prefix is a pure cached read (~1/12 of the cold write the next turn
// would otherwise pay); the window bounds the speculation on threads that
// went quiet for good. Live-log economics behind the default window are in
// the config comment.
const KEEPALIVE_MARGIN_MS = 5 * 60 * 1000;
const keepaliveIntervalMs = () => getLlmBackend().promptCacheTtlMs - KEEPALIVE_MARGIN_MS;

// A session.state write the log did not take (the database was away) is
// retried on its own until it lands: the main thread is eternal and has no
// terminal to settle its course, so a lost `wait` would read "running" in
// the console until the next turn. First retry after STATE_RETRY_MS,
// doubling up to STATE_RETRY_MAX_MS while the outage lasts.
const STATE_RETRY_MS = 5_000;
const STATE_RETRY_MAX_MS = 5 * 60 * 1000;

export type CoordinatorRun = {
  accept: (event: Event) => void;
};

// Tests can substitute the model client, journal writer and timer delays.
export type CoordinatorRunDeps = TurnClients & {
  journal?: JournalWriter;
  stateRetryMs?: number;
  keepaliveIntervalMs?: number;
};

// Coordinator turns in flight, process-wide — the restart module's busy
// check: a wake increments synchronously (accept → loop before the first
// await), so "no turn and 20s of log quiet" cannot race a fresh wake.
let activeTurns = 0;

export function hasActiveCoordinatorTurns(): boolean {
  return activeTurns > 0;
}

// The volatile counterpart of the static head: the authoritative current
// time and the active child threads, rendered fresh every turn into the
// prompt's uncached tail (§8.1). Current run state lives here, not in the
// function definitions — spawns must not reset the cache head. Direct
// children only: grandchildren are invisible by construction (§5.2).
// Exported for offline rendering (scripts/render-context.ts).
// The newest session.state of each remote child — what the secretary must
// know to tell a sleeping (paused) or asking (act) remote thread from a
// working one; other children have no such word in the status (their
// lifecycle events say enough).
export async function readRemoteChildStates(children: Thread[]): Promise<Record<string, string>> {
  const remote = children.filter(child => child.remote).map(child => child.id);

  if (!remote.length) {
    return {};
  }

  const rows = await prisma.$queryRaw<Array<{ threadId: string; state: string | null }>>`
    SELECT DISTINCT ON (thread_id) thread_id AS "threadId", payload ->> 'state' AS state
    FROM events
    WHERE thread_id IN (${Prisma.join(remote)}) AND type = 'session.state'
    ORDER BY thread_id, seq DESC`;

  return Object.fromEntries(rows.filter(row => row.state).map(row => [row.threadId, row.state!]));
}

const REMOTE_STATE_WORDS: Record<string, string> = { run: 'working', wait: 'idle', act: 'needs a decision', paused: 'paused (asleep; a message wakes it)' };

export function buildStatusText(children: Thread[], projects: ProjectModel[], workspaceId: string, remoteStates: Record<string, string> = {}): string {
  const lines = [`[status — authoritative, overrides the transcript]`, `time: ${new Date().toISOString()}`];
  // The restart in the way as this workspace may see it: the reason only
  // when the request is its own (src/runtime/restart.ts).
  const pendingRestart = getPendingRestart(workspaceId);

  if (pendingRestart) {
    const origin = pendingRestart.own ? `(${pendingRestart.reason})` : '(requested from another workspace)';

    lines.push(
      `restart pending: requested ${pendingRestart.requestedAt.toISOString()} ${origin} — happens once no agent turn is in flight and the log goes quiet (threads between turns continue after it); avoid starting new threads`,
    );
  }

  // Event-log consumers that cannot reach the database right now: their
  // delivery (runs, Telegram, restart requests) is paused, not lost — they
  // retry by themselves and resume from their cursor.
  const failingConsumers = getFailingConsumers();

  if (failingConsumers.length) {
    const details = failingConsumers
      .map(consumer => `${consumer.name} (since ${consumer.failing!.since.toISOString()}, ${consumer.failing!.failures} failed rounds: ${consumer.failing!.lastError})`)
      .join('; ');

    lines.push(
      `event delivery degraded — the database is unreachable for: ${details}. Delivery is paused and resumes by itself; tell the user if they ask why agents are silent`,
    );
  }

  if (children.length) {
    lines.push('active child threads:');

    for (const child of children) {
      const remoteState = child.remote ? ` remote state=${REMOTE_STATE_WORDS[remoteStates[child.id] ?? ''] ?? 'working'}` : '';

      lines.push(
        `- threadId=${child.id} agent=${child.agent}${child.title ? ` title=${JSON.stringify(child.title)}` : ''} started=${child.createdAt.toISOString()}${remoteState}`,
      );
    }
  } else {
    lines.push('active child threads: (none)');
  }

  // The live projects, most recently touched first — the showcase the
  // secretary matches conversations against (archived ones stay behind
  // projects_list).
  if (projects.length) {
    lines.push('projects:');

    for (const project of projects) {
      lines.push(`- slug=${project.slug} title=${JSON.stringify(project.title)} description=${JSON.stringify(project.description)}`);
    }
  } else {
    lines.push('projects: (none)');
  }

  return lines.join('\n');
}

export function createCoordinatorRun({ threadId, workspaceId }: { threadId: string; workspaceId: string }, deps: CoordinatorRunDeps = {}): CoordinatorRun {
  const journal = deps.journal ?? createJournalWriter();
  const driver = getTurnDriver(deps);
  let wakePending = false;
  let running = false;

  // The course of the main thread for the console's header and lists: the
  // same session.state the SDK journals write for the inner sessions of the
  // child threads (src/harness/session-journal.ts — actor 'agent', the
  // thread's agent name, no addressee), authored here because the
  // coordinator has no SDK session behind it. `run` goes out before the
  // model's first request of a turn, `wait` once the loop has nothing left
  // to run. `state` is the state this run knows the log to hold: the last
  // one it wrote, taken at the call (so the queued `wait` of a loop's exit
  // and the `run` of the next loop keep their order in the writer's chain)
  // and forgotten again when the writer reports the write lost — null means
  // unknown (a fresh run, or a lost write), and a state write of any value
  // goes out; a lost one is retried by itself (STATE_RETRY_MS). So a loop
  // whose wakes rendered to nothing writes nothing once the state is known,
  // and a `run` a dead process left behind is the boot sweep's business
  // (settleMainThreadStates). Not part of the transcript (getTranscript
  // excludes session.*) and routed to no one (ROUTED_TYPES) — the write
  // does not wake this very run.
  let state: SessionState | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let retryDelay = deps.stateRetryMs ?? STATE_RETRY_MS;

  const retryState = (next: SessionState): void => {
    if (retryTimer) {
      clearTimeout(retryTimer);
    }

    retryTimer = setTimeout(() => {
      retryTimer = null;

      // Only while nothing newer was written in between: a later write that
      // landed made the log current, a later one that was lost armed its own
      // retry.
      if (state === null) {
        void setState(next);
      }
    }, retryDelay);
    retryTimer.unref();
    retryDelay = Math.min(retryDelay * 2, STATE_RETRY_MAX_MS);
  };

  const setState = async (next: SessionState): Promise<void> => {
    if (state === next) {
      return;
    }

    state = next;

    const written = await journal.write(threadId, [{ type: 'session.state', payload: { state: next } }]);

    if (written) {
      retryDelay = deps.stateRetryMs ?? STATE_RETRY_MS;
    } else if (state === next) {
      state = null;
      retryState(next);
    }
  };

  // Cache-diagnostics baseline: the id of the thread's last request with the
  // current prefix (a turn's first request or a prewarm ping). The server
  // compares the next request's reuse against it, for free.
  let lastResponseId: string | null = null;
  let lastTurnAt = 0;
  let keepaliveTimer: NodeJS.Timeout | null = null;

  const armKeepalive = (): void => {
    if (keepaliveTimer) {
      clearTimeout(keepaliveTimer);
      keepaliveTimer = null;
    }

    // Pings refresh an explicit prompt cache (OpenAI's, Anthropic's
    // breakpoints); a backend with an automatic prefix cache has nothing to
    // keep warm.
    if (config.coordinatorCacheKeepaliveWindowMs <= 0 || getLlmBackend().promptCache !== 'explicit') {
      return;
    }

    keepaliveTimer = setTimeout(() => {
      keepaliveTimer = null;
      void keepalive();
    }, deps.keepaliveIntervalMs ?? keepaliveIntervalMs());
    keepaliveTimer.unref();
  };

  const keepalive = async (): Promise<void> => {
    // A turn in flight refreshes the prefix itself and re-arms on exit.
    if (running) {
      return;
    }

    if (Date.now() - lastTurnAt > config.coordinatorCacheKeepaliveWindowMs) {
      return;
    }

    try {
      const port = await coordinatorPort(workspaceId, threadId);
      const head = { model: config.mainModel, ...port.head };
      // No status: the ping refreshes the frozen prefix and nothing after
      // it — the status would ride behind the last breakpoint at the
      // uncached rate for no one to read.
      const prompt = buildKeepalivePrompt({ threadId, ...head, grantKey: port.grantKey });

      // Nothing to keep warm: the state was reset, the head changed or the
      // prefix already went cold — the keep-alive ends here.
      if (!prompt) {
        return;
      }

      lastResponseId = await driver.prewarmPrompt({
        ...head,
        prompt,
        metrics: {
          workspaceId,
          threadId,
          lastSeq: prompt.lastSeq,
          requestedModel: config.mainModel,
          purpose: 'keepalive',
        },
        cacheComparisonResponseId: lastResponseId,
      });
      markPromptStateWarm(threadId);
    } catch (error) {
      // The metrics writer records failed API calls in llm_requests.
      console.error(`[coordinator:${threadId}] cache keep-alive failed:`, error);
    }

    armKeepalive();
  };

  const turn = async (model: string): Promise<void> => {
    const events = await getTranscript(threadId, { last: HISTORY_LIMIT });

    if (!events.length) {
      return;
    }

    const lastSeq = events.at(-1)!.seq;
    const port = await coordinatorPort(workspaceId, threadId);
    const children = await listThreads(workspaceId, { status: 'active', parentId: threadId });
    const projects = await listProjects(workspaceId, { archived: false });

    const head = { model, ...port.head };
    const prompt = buildTurnPrompt({
      threadId,
      events,
      lastSeq,
      grantKey: port.grantKey,
      snapshotFull: events.length >= HISTORY_LIMIT,
      ...head,
      statusText: buildStatusText(children, projects, workspaceId, await readRemoteChildStates(children)),
    });

    // The new events rendered to nothing — the model has nothing to react
    // to; they will ride along with the next turn's chunk.
    if (!prompt) {
      return;
    }

    // In the log before the request goes out: the write resolves once
    // written or given up on (the writer never throws into the turn).
    await setState('run');

    const openings = catalogOpenings(threadId);
    const outcome = await driver.runTurn({
      ...head,
      prompt,
      metrics: {
        workspaceId,
        threadId,
        lastSeq,
        requestedModel: model,
        purpose: 'turn',
      },
      dispatch: async call => port.dispatch(call, openings),
      deliverText: text => deliverThreadMessage({ caller: { workspaceId, threadId, agentName: 'coordinator' }, program: null }, text),
      cacheComparisonResponseId: lastResponseId,
    });

    lastResponseId = outcome.firstResponseId;
    lastTurnAt = Date.now();
  };

  // A failed turn is journaled into the thread; it does not self-retrigger
  // — the next wake comes from the next event. The one exception: a model
  // the backend could not serve hands the turn to the fallback model, when
  // one is configured. The retry is a turn of its own, built from a fresh
  // snapshot of the log, so whatever the failed attempt had already done
  // (its calls and messages are events) is in front of the fallback model;
  // the failure is journaled first and names the model that takes over.
  // Every turn starts on the coordinator model again: the backend's own
  // retries are the only wait, and the turn after the outage needs no
  // switch back. Returns the fallback model the turn is to be retried on.
  const failed = async (error: unknown, model: string, retry: boolean): Promise<string | null> => {
    const configured = retry && isModelUnavailable(error) ? config.mainFallbackModel : null;
    const fallbackModel = configured === model ? null : configured;

    console.error(`[coordinator:${threadId}] turn failed on ${model}${fallbackModel ? `, retrying on ${fallbackModel}` : ''}:`, error);

    await appendEvent({
      type: SYSTEM_EXCEPTION,
      actor: 'system',
      workspaceId,
      threadId,
      payload: {
        scope: 'coordinator-turn',
        error: error instanceof Error ? error.message : String(error),
        model,
        ...(fallbackModel ? { fallbackModel } : {}),
      },
    }).catch(appendError => {
      console.error(`[coordinator:${threadId}] failed to journal turn error:`, appendError);
    });

    return fallbackModel;
  };

  const loop = async (): Promise<void> => {
    running = true;
    activeTurns += 1;

    try {
      while (wakePending) {
        wakePending = false;

        const model = config.mainModel;
        let fallbackModel: string | null = null;

        try {
          await turn(model);
        } catch (error) {
          fallbackModel = await failed(error, model, true);
        }

        if (fallbackModel) {
          try {
            await turn(fallbackModel);
          } catch (error) {
            await failed(error, fallbackModel, false);
          }
        }
      }
    } finally {
      // Queued, not awaited: the loop's exit stays synchronous after its
      // last turn, so a wake arriving now is not lost between the while
      // check and `running = false`. The writer's chain keeps the order.
      void setState('wait');
      running = false;
      activeTurns -= 1;
      // Armed after every loop, including skipped and failed turns: the
      // ping itself checks whether there is still a warm prefix to refresh.
      armKeepalive();
    }
  };

  return {
    accept: () => {
      wakePending = true;

      if (!running) {
        void loop();
      }
    },
  };
}

// Boot sweep: a main thread whose newest session.state is `run` was left so
// by a process that died mid-turn — the model is not working, and the
// coordinator rises lazily on the next routed event only, which after a
// crash (the router's cursor already past the message that started the
// turn) may be hours away. Settles each such thread to `wait` before the
// router starts, so no run of this process has written anything yet.
// Observational like the writes of a run: a failure is logged, the boot
// goes on. Returns the number of threads settled.
export async function settleMainThreadStates(deps: { journal?: JournalWriter } = {}): Promise<number> {
  const journal = deps.journal ?? createJournalWriter();
  let settled = 0;

  try {
    for (const thread of await listMainThreads()) {
      const last = await getLastThreadEvent(thread.id, 'session.state');

      if (!last || sessionStateFrom(last.payload) !== 'run') {
        continue;
      }

      if (await journal.write(thread.id, [{ type: 'session.state', payload: { state: 'wait' } }])) {
        settled += 1;
      }
    }
  } catch (error) {
    console.error('[coordinator] settling the main threads failed:', error);
  }

  if (settled) {
    console.log(`[coordinator] settled ${settled} main thread(s) left in \`run\` by the previous process`);
  }

  return settled;
}
