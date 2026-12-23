// The run of turns: Balabash's own harness for an agent without an SDK
// session behind it. Where a session agent hands its context and its loop to
// a CLI (claude-sdk, codex-sdk), an agent that runs on turns gets both from
// here: every turn its prompt is assembled anew from the thread's log
// (openai/prompt-builder.ts over openai/transcript.ts), sent to the
// installation's LLM backend through the turn driver (turn-driver.ts) and
// its calls dispatched through the turn port (turn-port.ts).
//
// Wake cadence is coalescing, the v1 pattern: an inbox event is only a wake
// signal, each turn is built from a fresh transcript snapshot, so any number
// of pending wakes collapse into one turn. Between events nothing runs.
//
// What differs between the agents that run here is declared by the agent
// (TurnAgent); the first of them is the secretary (src/coordinator).

import type { AgentPassport, EffortLevel, Event } from '../core/contract.ts';
import { appendEvent } from '../core/append.ts';
import { getTranscript } from '../core/events.ts';
import { SYSTEM_EXCEPTION } from '../core/envelope.ts';
import type { SessionState } from '../projections/session.ts';
import { deliverThreadMessage } from '../tree/thread-verbs.ts';
import { buildTurnPrompt, buildKeepalivePrompt, catalogOpenings, markPromptStateWarm } from './openai/prompt-builder.ts';
import { getLlmBackend } from './openai/backend.ts';
import { isModelUnavailable } from './openai/turn.ts';
import { createJournalWriter } from './session-journal.ts';
import type { JournalWriter } from './session-journal.ts';
import type { TurnLimits } from './turn-contract.ts';
import { getTurnDriver, type TurnClients } from './turn-driver.ts';
import { createTurnPort } from './turn-port.ts';

// An agent that runs on turns. Every value is read when a turn or a ping
// needs it, never captured by a run: an agent whose settings come from the
// configuration declares them as getters.
export type TurnAgent = {
  // The agent's grant, and its name: the author of what a turn says and the
  // one whose events are ambient in its own transcript.
  passport: AgentPassport;
  // The role's instructions around the turn contract paragraph of the
  // configured backend (turn-port.ts) — part of the prompt-cache head: keep
  // the text byte-stable.
  instructions: (turnContract: string) => string;
  // The model of a turn, and the one a turn is retried on when the backend
  // could not serve the first (null — no retry).
  model: string;
  fallbackModel: string | null;
  // Reasoning effort, where the backend takes one.
  effort: EffortLevel;
  transcript: {
    // Char budget of a rebuilt transcript.
    charLimit: number;
    // Chars the frozen chunks may grow to between rebuilds (explicit prompt
    // cache only).
    maxTotalChars: number;
    // Raw snapshot window in events, taken with a margin: the transcript
    // builder selects from it by char budget, so the effective depth per
    // event class differs.
    historyLimit: number;
  };
  limits: TurnLimits;
  // How long after the last turn the thread's cached prefix is kept warm
  // with prewarm pings; 0 disables.
  keepaliveWindowMs: number;
  // The volatile counterpart of the static head, rendered fresh every turn
  // into the prompt's uncached tail (§8.1): the authoritative present of the
  // thread — the time, what is running. Current state lives here, not in
  // the instructions or the function definitions: it must not reset the
  // cache head.
  status: (thread: { workspaceId: string; threadId: string }) => Promise<string>;
};

// Prompt-cache keep-alive: after a turn, the thread's cached prefix is
// refreshed with a prewarm ping every keepaliveIntervalMs() (the backend's
// cache TTL — 30 minutes on OpenAI, 1 hour on Anthropic — minus a margin
// for scheduling jitter and the request itself) for as long as the agent's
// keepaliveWindowMs since the last turn. A ping on a warm prefix is a pure
// cached read (~1/12 of the cold write the next turn would otherwise pay);
// the window bounds the speculation on threads that went quiet for good.
const KEEPALIVE_MARGIN_MS = 5 * 60 * 1000;
const keepaliveIntervalMs = () => getLlmBackend().promptCacheTtlMs - KEEPALIVE_MARGIN_MS;

// A session.state write the log did not take (the database was away) is
// retried on its own until it lands: a thread that waits for its next event
// has nothing else to settle its course, so a lost `wait` would read
// "running" in the console until the next turn. First retry after
// STATE_RETRY_MS, doubling up to STATE_RETRY_MAX_MS while the outage lasts.
const STATE_RETRY_MS = 5_000;
const STATE_RETRY_MAX_MS = 5 * 60 * 1000;

export type TurnRun = {
  accept: (event: Event) => void;
};

// Tests can substitute the model client, journal writer and timer delays.
export type TurnRunDeps = TurnClients & {
  journal?: JournalWriter;
  stateRetryMs?: number;
  keepaliveIntervalMs?: number;
};

// Turns in flight, process-wide and of every agent — the restart module's
// busy check: a wake increments synchronously (accept → loop before the
// first await), so "no turn and 20s of log quiet" cannot race a fresh wake.
let activeTurns = 0;

export function hasActiveTurns(): boolean {
  return activeTurns > 0;
}

export function createTurnRun(agent: TurnAgent, { threadId, workspaceId }: { threadId: string; workspaceId: string }, deps: TurnRunDeps = {}): TurnRun {
  const journal = deps.journal ?? createJournalWriter();
  const driver = getTurnDriver(deps);
  const { name } = agent.passport;
  let wakePending = false;
  let running = false;

  // The course of the thread for the console's header and lists: the same
  // session.state the SDK journals write for the inner sessions of the
  // session agents' threads (session-journal.ts — actor 'agent', the
  // thread's agent name, no addressee), authored here because no SDK session
  // stands behind the thread. `run` goes out before the model's first
  // request of a turn, `wait` once the loop has nothing left to run. `state`
  // is the state this run knows the log to hold: the last one it wrote,
  // taken at the call (so the queued `wait` of a loop's exit and the `run`
  // of the next loop keep their order in the writer's chain) and forgotten
  // again when the writer reports the write lost — null means unknown (a
  // fresh run, or a lost write), and a state write of any value goes out; a
  // lost one is retried by itself (STATE_RETRY_MS). So a loop whose wakes
  // rendered to nothing writes nothing once the state is known, and a `run`
  // a dead process left behind is the boot sweep's business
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
    if (agent.keepaliveWindowMs <= 0 || getLlmBackend().promptCache !== 'explicit') {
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

    if (Date.now() - lastTurnAt > agent.keepaliveWindowMs) {
      return;
    }

    try {
      const model = agent.model;
      const port = await createTurnPort(agent, workspaceId, threadId);
      const head = { model, effort: agent.effort, ...port.head };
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
          requestedModel: model,
          purpose: 'keepalive',
        },
        cacheComparisonResponseId: lastResponseId,
      });
      markPromptStateWarm(threadId);
    } catch (error) {
      // The metrics writer records failed API calls in llm_requests.
      console.error(`[${name}:${threadId}] cache keep-alive failed:`, error);
    }

    armKeepalive();
  };

  const turn = async (model: string): Promise<void> => {
    const { charLimit, maxTotalChars, historyLimit } = agent.transcript;
    const events = await getTranscript(threadId, { last: historyLimit });

    if (!events.length) {
      return;
    }

    const lastSeq = events.at(-1)!.seq;
    const port = await createTurnPort(agent, workspaceId, threadId);
    const statusText = await agent.status({ workspaceId, threadId });

    const head = { model, effort: agent.effort, ...port.head };
    const prompt = buildTurnPrompt({
      threadId,
      events,
      lastSeq,
      grantKey: port.grantKey,
      snapshotFull: events.length >= historyLimit,
      transcript: { self: name, charLimit, maxTotalChars },
      ...head,
      statusText,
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
      limits: agent.limits,
      prompt,
      metrics: {
        workspaceId,
        threadId,
        lastSeq,
        requestedModel: model,
        purpose: 'turn',
      },
      dispatch: async call => port.dispatch(call, openings),
      deliverText: text => deliverThreadMessage({ caller: { workspaceId, threadId, agentName: name }, program: null }, text),
      cacheComparisonResponseId: lastResponseId,
    });

    lastResponseId = outcome.firstResponseId;
    lastTurnAt = Date.now();
  };

  // A failed turn is journaled into the thread; it does not self-retrigger
  // — the next wake comes from the next event. The one exception: a model
  // the backend could not serve hands the turn to the fallback model, when
  // the agent has one. The retry is a turn of its own, built from a fresh
  // snapshot of the log, so whatever the failed attempt had already done
  // (its calls and messages are events) is in front of the fallback model;
  // the failure is journaled first and names the model that takes over.
  // Every turn starts on the agent's model again: the backend's own
  // retries are the only wait, and the turn after the outage needs no
  // switch back. Returns the fallback model the turn is to be retried on.
  const failed = async (error: unknown, model: string, retry: boolean): Promise<string | null> => {
    const configured = retry && isModelUnavailable(error) ? agent.fallbackModel : null;
    const fallbackModel = configured === model ? null : configured;

    console.error(`[${name}:${threadId}] turn failed on ${model}${fallbackModel ? `, retrying on ${fallbackModel}` : ''}:`, error);

    await appendEvent({
      type: SYSTEM_EXCEPTION,
      actor: 'system',
      workspaceId,
      threadId,
      payload: {
        scope: `${name}-turn`,
        error: error instanceof Error ? error.message : String(error),
        model,
        ...(fallbackModel ? { fallbackModel } : {}),
      },
    }).catch(appendError => {
      console.error(`[${name}:${threadId}] failed to journal turn error:`, appendError);
    });

    return fallbackModel;
  };

  const loop = async (): Promise<void> => {
    running = true;
    activeTurns += 1;

    try {
      while (wakePending) {
        wakePending = false;

        const model = agent.model;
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
