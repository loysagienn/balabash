// The coordinator: the agent of the workspace's main thread (§7) — the
// secretary. It runs on turns (src/harness/turn-run.ts): this module
// declares what is its own — the role's instructions, its settings from the
// configuration, the status block of the main thread — and settles the main
// threads at boot. Static, inside src/ — dynamic agents cannot replace it.

import type { Thread } from '../core/contract.ts';
import { listMainThreads, listThreads } from '../core/threads.ts';
import { config } from '../config/index.ts';
import { listProjects } from '../projects/store.ts';
import type { ProjectModel } from '../projects/store.ts';
import type { JournalWriter } from '../harness/session-journal.ts';
import { createTurnRun, settleLeftRunning } from '../harness/turn-run.ts';
import { childThreadLines, readRemoteChildStates, statusHeadLines } from '../harness/turn-status.ts';
import type { TurnAgent, TurnRun, TurnRunDeps } from '../harness/turn-run.ts';
import { coordinator } from '../../agents/access.ts';
import { buildCoordinatorInstructions } from './instructions.ts';

export type CoordinatorRun = TurnRun;
export type CoordinatorRunDeps = TurnRunDeps;

// The status block of a main thread: what every agent on turns shows
// (src/harness/turn-status.ts) and the live projects. Exported for offline
// rendering (scripts/render-context.ts).
export function buildStatusText(children: Thread[], projects: ProjectModel[], workspaceId: string, remoteStates: Record<string, string> = {}): string {
  const lines = [...statusHeadLines(workspaceId), ...childThreadLines(children, remoteStates)];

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
  turns: {
    instructions: buildCoordinatorInstructions,
    charter: false,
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
// router starts (settleLeftRunning). Returns the number of threads settled.
export async function settleMainThreadStates(deps: { journal?: JournalWriter } = {}): Promise<number> {
  let settled = 0;

  try {
    settled = await settleLeftRunning(await listMainThreads(), deps);
  } catch (error) {
    console.error('[coordinator] settling the main threads failed:', error);
  }

  if (settled) {
    console.log(`[coordinator] settled ${settled} main thread(s) left in \`run\` by the previous process`);
  }

  return settled;
}
