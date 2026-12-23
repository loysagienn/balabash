// The coordinator: the agent of the workspace's main thread (§7) — the
// secretary. It runs on turns (src/harness/turn-run.ts): this module
// declares what is its own — the role's instructions, its settings from the
// configuration, the status block of the main thread — and settles the main
// threads at boot. Static, inside src/ — dynamic agents cannot replace it.

import type { Thread } from '../core/contract.ts';
import { getLastThreadEvent } from '../core/events.ts';
import { listMainThreads, listThreads } from '../core/threads.ts';
import { prisma } from '../db/client.ts';
import { Prisma } from '../../prisma-generated/client.ts';
import { config } from '../config/index.ts';
import { listProjects } from '../projects/store.ts';
import type { ProjectModel } from '../projects/store.ts';
import { getFailingConsumers } from '../core/consumers.ts';
import { getPendingRestart } from '../runtime/restart.ts';
import { createJournalWriter } from '../harness/session-journal.ts';
import type { JournalWriter } from '../harness/session-journal.ts';
import { createTurnRun } from '../harness/turn-run.ts';
import type { TurnAgent, TurnRun, TurnRunDeps } from '../harness/turn-run.ts';
import { sessionStateFrom } from '../projections/session.ts';
import { coordinator } from '../../agents/access.ts';
import { buildCoordinatorInstructions } from './instructions.ts';

export type CoordinatorRun = TurnRun;
export type CoordinatorRunDeps = TurnRunDeps;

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

// The secretary as an agent that runs on turns. Its settings are the
// installation's (src/config), read at every turn.
export const secretary: TurnAgent = {
  passport: coordinator,
  instructions: buildCoordinatorInstructions,
  get model() {
    return config.mainModel;
  },
  get fallbackModel() {
    return config.mainFallbackModel;
  },
  get effort() {
    return config.coordinatorEffort;
  },
  get transcript() {
    return { charLimit: config.coordinatorTranscriptChars, maxTotalChars: 200_000, historyLimit: 400 };
  },
  limits: { maxIterations: 16, maxOutputTokens: 16_000 },
  get keepaliveWindowMs() {
    return config.coordinatorCacheKeepaliveWindowMs;
  },
  status: async ({ workspaceId, threadId }) => {
    const children = await listThreads(workspaceId, { status: 'active', parentId: threadId });
    const projects = await listProjects(workspaceId, { archived: false });

    return buildStatusText(children, projects, workspaceId, await readRemoteChildStates(children));
  },
};

// The run of a main thread: the secretary's turns over it.
export function createCoordinatorRun(thread: { threadId: string; workspaceId: string }, deps: CoordinatorRunDeps = {}): CoordinatorRun {
  return createTurnRun(secretary, thread, deps);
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
