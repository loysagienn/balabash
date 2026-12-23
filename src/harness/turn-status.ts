// The parts of a status block every agent that runs on turns shows
// (TurnAgentSpec.status): the volatile counterpart of the static head — the
// authoritative current time, what stands in the way of the system and the
// active child threads — rendered fresh every turn into the prompt's
// uncached tail (§8.1). Current run state lives here, not in the function
// definitions — spawns must not reset the cache head. An agent's own status
// puts these together with what is its own (the secretary — the projects).

import type { Thread } from '../core/contract.ts';
import { getFailingConsumers } from '../core/consumers.ts';
import { prisma } from '../db/client.ts';
import { Prisma } from '../../prisma-generated/client.ts';
import { getPendingRestart } from '../runtime/restart.ts';

// The head of every status block: its title, the time, and what the system
// has in the way right now — a pending restart, a degraded delivery.
export function statusHeadLines(workspaceId: string): string[] {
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

  return lines;
}

// The newest session.state of each remote child — what the reader must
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

// The active child threads of the reader's thread. Direct children only:
// grandchildren are invisible by construction (§5.2).
export function childThreadLines(children: Thread[], remoteStates: Record<string, string> = {}): string[] {
  if (!children.length) {
    return ['active child threads: (none)'];
  }

  const lines = ['active child threads:'];

  for (const child of children) {
    const remoteState = child.remote ? ` remote state=${REMOTE_STATE_WORDS[remoteStates[child.id] ?? ''] ?? 'working'}` : '';

    lines.push(
      `- threadId=${child.id} agent=${child.agent}${child.title ? ` title=${JSON.stringify(child.title)}` : ''} started=${child.createdAt.toISOString()}${remoteState}`,
    );
  }

  return lines;
}
