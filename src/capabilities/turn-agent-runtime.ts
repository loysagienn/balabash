// The runs of the threads whose agent runs on turns (TurnAgentDeclaration):
// the router's hooks for them. Such a thread has no session to keep — its
// context is the log — so its run is spawned on thread.started and, after a
// restart, simply risen again on the first event addressed to the thread;
// every boot addresses it one (system.restarted, src/runtime/restart.ts).

import type { Event, Thread } from '../core/contract.ts';
import { appendEvent } from '../core/append.ts';
import { THREAD_FAILED } from '../core/envelope.ts';
import { createTurnRun } from '../harness/turn-run.ts';
import type { TurnAgent, TurnRunDeps } from '../harness/turn-run.ts';
import type { RoutedRun } from '../runtime/router.ts';
import { getAgent, isTurnAgent } from './agent-catalog.ts';

// Tests substitute the agent (the catalog is the repository's) and what a
// run of turns lets them substitute.
export type TurnAgentRunDeps = TurnRunDeps & { agent?: TurnAgent };

function turnAgentOf(thread: Thread, deps: TurnAgentRunDeps): TurnAgent | null {
  if (deps.agent) {
    return deps.agent;
  }

  const declaration = getAgent(thread.agent);

  return declaration && isTurnAgent(declaration) ? { passport: declaration, turns: declaration.turns } : null;
}

function routedRun(agent: TurnAgent, thread: Thread, deps: TurnAgentRunDeps): RoutedRun {
  const run = createTurnRun(agent, { threadId: thread.id, workspaceId: thread.workspaceId }, deps);

  return {
    accept: run.accept,
    abort: reason => run.abort(reason),
    interrupt: run.interrupt,
  };
}

// Lazy rise: the run of an active thread run on turns, built on the first
// event delivered to it — after a restart, or when the spawn was missed.
// null when the catalog no longer knows the agent as one that runs on
// turns: the thread stays as it is, and the miss is logged.
export function riseTurnAgentRun(thread: Thread, deps: TurnAgentRunDeps = {}): RoutedRun | null {
  const agent = turnAgentOf(thread, deps);

  if (!agent) {
    console.error(`[turn-agent:${thread.id}] no agent "${thread.agent}" that runs on turns — the thread has no run`);

    return null;
  }

  return routedRun(agent, thread, deps);
}

// Spawn on thread.started: the run is built and woken at once — a run of
// turns does nothing without a wake, and the spawn prompt is what its first
// turn reads in the transcript (the `input` of its own thread.started).
// Returns null when the run cannot start; the failure is journaled as the
// thread's terminal, so the parent learns about it the ordinary way.
export async function spawnTurnAgentRun(thread: Thread, startedEvent: Event, deps: TurnAgentRunDeps = {}): Promise<RoutedRun | null> {
  const fail = async (error: string): Promise<null> => {
    await appendEvent({
      type: THREAD_FAILED,
      actor: 'system',
      workspaceId: thread.workspaceId,
      threadId: thread.id,
      payload: { error },
    }).catch(appendError => {
      console.error(`[turn-agent:${thread.id}] failed to journal spawn failure:`, appendError);
    });

    return null;
  };

  const agent = turnAgentOf(thread, deps);

  if (!agent) {
    return fail(`Unknown agent "${thread.agent}" that runs on turns`);
  }

  const { input } = startedEvent.payload;

  if (typeof input !== 'string' || !input.trim()) {
    return fail(`Invalid input for agent "${thread.agent}": the spawn input must be a non-empty prompt string`);
  }

  const run = routedRun(agent, thread, deps);

  console.log(`[turn-agent:${thread.id}] started agent "${agent.passport.name}"`);
  run.accept(startedEvent);

  return run;
}
