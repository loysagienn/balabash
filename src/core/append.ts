// The single write point of the event log (design doc §4.3). Owns the
// envelope: one-hop validation, dead-target redirect, terminal serialization
// and the synchronous threads projection — lifecycle events and their
// projection rows are written in one transaction (§5.3).

import type { Prisma } from '../../prisma-generated/client.ts';
import { prisma } from '../db/client.ts';
import type { Event, JsonObject, JsonValue } from './contract.ts';
import {
  AppendError,
  TERMINAL_TYPES,
  THREAD_CANCEL,
  THREAD_CANCELLED,
  THREAD_COMPLETED,
  THREAD_DECIDE,
  THREAD_FINISH,
  THREAD_INTERRUPT,
  THREAD_PAUSE,
  THREAD_PROGRESS,
  THREAD_STARTED,
  toEvent,
  validateEnvelope,
} from './envelope.ts';
import type { AppendInput } from './envelope.ts';
import { notifyAppended } from './live.ts';
import { threadCompletionFields, threadStartFields } from '../projections/thread.ts';
import { projectRecord } from '../projects/store.ts';

// jsonb and text cannot hold U+0000 (PostgreSQL 22P05 "unsupported Unicode
// escape sequence" / "invalid byte sequence"): a payload carrying it — a
// tool's output that read a binary, a page fetched as text — would fail
// the append and the event would be lost (a Codex Shell whose end never
// reached the log, 2026-10-10). The write point replaces it with U+FFFD in
// every string, keys included; a payload without it is returned as is.
// Two keys of one object that differ only in U+0000 against U+FFFD fold
// into one (the later wins): keys come from code and from the model's
// JSON, none carries U+0000 — a lookup by the original key would miss
// either way, and an invented representation of both has no reader.
export function storablePayload(payload: JsonObject): JsonObject {
  return storable(payload) as JsonObject;
}

function storable(value: JsonValue): JsonValue {
  if (typeof value === 'string') {
    return value.includes('\u0000') ? value.replaceAll('\u0000', '\uFFFD') : value;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map(item => {
      const next = storable(item);

      changed ||= next !== item;

      return next;
    });

    return changed ? items : value;
  }

  if (typeof value === 'object' && value !== null) {
    let changed = false;
    const entries = Object.entries(value).map(([key, item]) => {
      const nextKey = storable(key) as string;
      const next = storable(item);

      changed ||= nextKey !== key || next !== item;

      return [nextKey, next] as const;
    });

    return changed ? Object.fromEntries(entries) : value;
  }

  return value;
}

export type AppendResult =
  | { written: true; event: Event }
  // No-op appends (§4.3): a second terminal for an already-terminated thread,
  // or a cancel whose target is already terminal — the goal is already met.
  | { written: false; reason: 'already_terminal' | 'target_already_terminal' };

export type Tx = Prisma.TransactionClient;

// Row shape used for locking reads; column aliases match the Thread model.
type ThreadRow = {
  id: string;
  workspaceId: string;
  parentId: string | null;
  status: string;
};

async function lockThread(tx: Tx, id: string): Promise<ThreadRow | null> {
  const rows = await tx.$queryRaw<ThreadRow[]>`
    SELECT id, workspace_id AS "workspaceId", parent_id AS "parentId", status
    FROM threads WHERE id = ${id} FOR UPDATE`;

  return rows[0] ?? null;
}

async function lockActiveDescendants(tx: Tx, threadId: string): Promise<ThreadRow[]> {
  return tx.$queryRaw<ThreadRow[]>`
    WITH RECURSIVE subtree AS (
      SELECT id FROM threads WHERE parent_id = ${threadId}
      UNION ALL
      SELECT t.id FROM threads t JOIN subtree s ON t.parent_id = s.id
    )
    SELECT id, workspace_id AS "workspaceId", parent_id AS "parentId", status
    FROM threads
    WHERE id IN (SELECT id FROM subtree) AND status = 'active'
    ORDER BY created_seq
    FOR UPDATE`;
}

async function createEvent(tx: Tx, input: AppendInput): Promise<Event> {
  const row = await tx.event.create({
    data: {
      type: input.type,
      actor: input.actor,
      taskSlug: input.task?.slug,
      taskRunId: input.task?.runId,
      agentName: input.agentName ?? null,
      workspaceId: input.workspaceId,
      threadId: input.threadId ?? null,
      targetThreadId: input.targetThreadId ?? null,
      payload: input.payload as Prisma.InputJsonValue,
      schemaVersion: input.schemaVersion ?? 1,
    },
  });

  return toEvent(row);
}

// ---------------------------------------------------------------------------
// The log lock: seq order is commit order. events.seq is allocated at
// insert, and without a lock transactions would commit in any order — a
// reader strictly after a cursor (the live tail, the console's stream, the
// consumers, the snapshot's stamp) that already stood on seq N+1 would
// never see an N committed later (a thread's terminal, written while its
// session journal appended the next event, stayed unseen in the console
// until a reload). Every transaction that writes the log takes one
// transaction-scoped advisory lock as its FIRST statement, so log writes
// commit one at a time in seq order and every cursor reads a prefix of the
// log. First, before any row lock: a log writer waiting for a row while
// holding the log lock, against a holder of that row waiting for the log
// lock, would be a deadlock — taken first, the log lock is never awaited
// while holding a row of a log writer. Writers that do not write the log
// never take it. The lock is per database: test stands on their own
// databases do not contend.

const LOG_LOCK_KEY = 0x62616c616261n; // "balaba" — one fixed key for the whole log

// The transaction clients that hold the log lock: appendEventIn refuses
// any other, so a write that skipped the lock fails loudly instead of
// reopening the window.
const logLocked = new WeakSet<Tx>();

export type LogTransactionOptions = { timeout?: number; maxWait?: number };

// A transaction that may write the log: the log lock first, then the
// caller's work (row locks, registry writes, appendEventIn). The caller
// tells the live tail after the commit (notifyAppended).
export function logTransaction<T>(work: (tx: Tx) => Promise<T>, options?: LogTransactionOptions): Promise<T> {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOG_LOCK_KEY}::bigint)`;
    logLocked.add(tx);

    return work(tx);
  }, options);
}

// What the writer asks the log to hold for one append beyond the log's own
// rules — checked in the append's transaction, under its locks, so that
// writers racing each other cannot pass it together.
export type AppendRules = {
  // thread.started: the most active children the parent may have. The append
  // is refused (`children_limit`) when the parent already has that many.
  maxOpenChildren?: number;
};

export async function appendEvent(input: AppendInput, rules: AppendRules = {}): Promise<AppendResult> {
  const result = await logTransaction(tx => appendEventIn(tx, input, rules));

  // After the commit: the live tail (src/core/live.ts) learns that the log
  // grew. A cascade wrote more than one event — the hub reads from the log
  // anyway, the seq is only a hint.
  if (result.written) {
    notifyAppended(result.event.seq);
  }

  return result;
}

// The append inside a transaction the caller owns — opened by
// logTransaction, which holds the log lock: a registry table changes and
// the event recording the change commit together, or neither does
// (src/core/registry-events.ts). The seq is allocated under the row locks
// the caller holds, so the log's order is the mutations' order. The caller
// tells the live tail after its commit (notifyAppended) — the hub reads the
// log itself, so a missed hint only costs the safety poll's delay.
export async function appendEventIn(tx: Tx, raw: AppendInput, rules: AppendRules = {}): Promise<AppendResult> {
  if (!logLocked.has(tx)) {
    throw new AppendError('log_lock_required', 'An append must run in a transaction opened by logTransaction (the log lock first)');
  }

  const payload = storablePayload(raw.payload);
  const input = payload === raw.payload ? raw : { ...raw, payload };

  validateEnvelope(input);

  if (input.type === THREAD_STARTED) {
    return appendThreadStarted(tx, input, rules);
  }

  if (TERMINAL_TYPES.has(input.type)) {
    return appendTerminal(tx, input);
  }

  if (
    input.type === THREAD_CANCEL ||
    input.type === THREAD_INTERRUPT ||
    input.type === THREAD_FINISH ||
    input.type === THREAD_PAUSE ||
    input.type === THREAD_DECIDE
  ) {
    return appendChildCommand(tx, input);
  }

  return appendGeneric(tx, input);
}

// ---------------------------------------------------------------------------
// thread.started: the event's threadId IS the new thread, target is the
// parent (§5.1). The projection row is created in the same transaction.

async function appendThreadStarted(tx: Tx, input: AppendInput, rules: AppendRules): Promise<AppendResult> {
  const threadId = input.threadId!;
  const { workspaceId, targetThreadId } = input;

  if (!workspaceId) {
    throw new AppendError('workspace_required', 'thread.started requires workspaceId');
  }

  const existing = await tx.thread.findUnique({ where: { id: threadId } });

  if (existing) {
    throw new AppendError('thread_exists', `Thread ${threadId} already exists`);
  }

  if (targetThreadId) {
    // Lock the parent row: serializes spawn against a concurrent cascade —
    // either the child is created before the cascade walks the subtree, or
    // the parent is already terminal and the spawn fails here.
    const parent = await lockThread(tx, targetThreadId);

    if (!parent) {
      throw new AppendError('target_not_found', `Parent thread ${targetThreadId} does not exist`);
    }

    if (parent.workspaceId !== workspaceId) {
      throw new AppendError('workspace_mismatch', `Parent thread belongs to another workspace`);
    }

    if (parent.status !== 'active') {
      throw new AppendError('parent_terminated', `Parent thread ${targetThreadId} is ${parent.status}`);
    }

    // The ceiling of open children, counted under the parent's row lock:
    // every active child counts, whatever it is doing — a waiting one, a
    // paused remote one, one that is writing its report.
    if (rules.maxOpenChildren !== undefined) {
      const open = await tx.thread.count({ where: { parentId: targetThreadId, status: 'active' } });

      if (open >= rules.maxOpenChildren) {
        throw new AppendError('children_limit', `Parent thread ${targetThreadId} has ${open} active children, the most it may have is ${rules.maxOpenChildren}`);
      }
    }
  } else {
    // A thread without a parent is the workspace's main thread — eternal and
    // unique (§5.5).
    const root = await tx.thread.findFirst({ where: { workspaceId, parentId: null } });

    if (root) {
      throw new AppendError('root_exists', `Workspace ${workspaceId} already has a main thread (${root.id})`);
    }
  }

  const event = await createEvent(tx, input);
  const { agent, title, projectId } = threadStartFields(input.payload);

  await tx.thread.create({
    data: {
      id: threadId,
      workspaceId,
      parentId: targetThreadId ?? null,
      agent,
      title,
      projectId,
      status: 'active',
      createdSeq: event.seq,
    },
  });

  // A thread outside any project — most are — has no date to move.
  if (projectId) {
    await bumpProjectRecency(tx, threadId);
  }

  return { written: true, event };
}

// ---------------------------------------------------------------------------
// Terminals: exactly one per thread, serialized by the thread row lock — the
// first one wins, a repeat is a no-op (§4.3). Terminating a thread cancels
// its whole active subtree in the same transaction (§5.4).

async function appendTerminal(tx: Tx, input: AppendInput): Promise<AppendResult> {
  const threadId = input.threadId!;
  const thread = await lockThread(tx, threadId);

  if (!thread) {
    throw new AppendError('thread_not_found', `Thread ${threadId} does not exist`);
  }

  if (thread.parentId === null) {
    throw new AppendError('main_thread_terminal', 'The main thread is eternal and cannot be terminated');
  }

  if (thread.status !== 'active') {
    return { written: false, reason: 'already_terminal' };
  }

  if (input.workspaceId !== thread.workspaceId) {
    throw new AppendError('workspace_mismatch', `Thread ${threadId} belongs to another workspace`);
  }

  if (input.targetThreadId && input.targetThreadId !== thread.parentId) {
    throw new AppendError('one_hop', 'A terminal is addressed to the parent thread');
  }

  const event = await createEvent(tx, { ...input, targetThreadId: thread.parentId });

  await tx.thread.update({
    where: { id: threadId },
    data: {
      status: input.type.slice('thread.'.length), // completed | failed | cancelled
      terminalSeq: event.seq,
      ...(input.type === THREAD_COMPLETED ? completionProjectionData(input.payload) : {}),
    },
  });

  if (input.type === THREAD_COMPLETED) {
    await bumpProjectRecency(tx, threadId);
  }

  await cascadeCancel(tx, thread, threadId);

  return { written: true, event };
}

// A thread of a project starting and a thread of a project completing are
// both work on the project: its updatedAt ("last worked", the order of the
// live list) moves without any agent touching the registry. A registry
// change is an event too (the console's snapshot is a projection of the log
// — src/core/registry-events.ts), so the bump is journaled as
// project.updated authored by the thread, in the transaction of the
// thread's own event, right after it. A project the row no longer finds
// (never deleted, so only a foreign or corrupt id) is skipped, not an error.
async function bumpProjectRecency(tx: Tx, threadId: string): Promise<void> {
  const thread = await tx.thread.findUniqueOrThrow({ where: { id: threadId }, select: { id: true, workspaceId: true, agent: true, projectId: true } });

  if (!thread.projectId) {
    return;
  }

  const project = await tx.project.findUnique({ where: { id: thread.projectId } });

  if (!project || project.workspaceId !== thread.workspaceId) {
    return;
  }

  const row = await tx.project.update({ where: { id: project.id }, data: { updatedAt: new Date() } });

  await appendEventIn(tx, {
    type: 'project.updated',
    actor: 'agent',
    agentName: thread.agent,
    threadId: thread.id,
    workspaceId: thread.workspaceId,
    payload: projectRecord(row),
  });
}

// Projection fields a thread.completed carries besides the terminal itself
// (src/projections/thread.ts), in the row's column types. Shared by the
// live append and the replay fold (threads.ts).
export function completionProjectionData(payload: JsonObject): {
  summary?: Prisma.InputJsonValue;
  title?: string;
  description?: string;
  projectId?: string;
} {
  const { summary, title, description, projectId } = threadCompletionFields(payload);

  return {
    ...(summary !== undefined ? { summary: summary as unknown as Prisma.InputJsonValue } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
  };
}

// A thread does not outlive its parent: mark every active descendant
// cancelled, one explicit thread.cancelled event each, so the log replays
// deterministically and the projection stays derivable.
async function cascadeCancel(tx: Tx, root: ThreadRow, cascadeFromThreadId: string): Promise<void> {
  const descendants = await lockActiveDescendants(tx, cascadeFromThreadId);

  for (const descendant of descendants) {
    const event = await createEvent(tx, {
      type: THREAD_CANCELLED,
      actor: 'system',
      workspaceId: root.workspaceId,
      threadId: descendant.id,
      targetThreadId: descendant.parentId,
      payload: { reason: 'parent_terminated', cascadeFromThreadId },
    });

    await tx.thread.update({
      where: { id: descendant.id },
      data: { status: 'cancelled', terminalSeq: event.seq },
    });
  }
}

// ---------------------------------------------------------------------------
// thread.cancel, thread.interrupt and the remote thread's finish / pause /
// decide: commands from parent to direct child. A command for an
// already-terminated child is a no-op — its goal (no run, no turn in flight)
// is already met, and the dead-target redirect would only spam the main
// thread with a command nothing acts on.

async function appendChildCommand(tx: Tx, input: AppendInput): Promise<AppendResult> {
  const { threadId, targetThreadId } = input;

  if (!targetThreadId) {
    throw new AppendError('target_required', `${input.type} requires targetThreadId`);
  }

  const target = await lockThread(tx, targetThreadId);

  if (!target) {
    throw new AppendError('target_not_found', `Thread ${targetThreadId} does not exist`);
  }

  if (target.parentId !== threadId) {
    throw new AppendError('one_hop', `${input.type} may only address a direct child`);
  }

  if (target.workspaceId !== input.workspaceId) {
    throw new AppendError('workspace_mismatch', `Thread ${targetThreadId} belongs to another workspace`);
  }

  if (target.status !== 'active') {
    return { written: false, reason: 'target_already_terminal' };
  }

  const event = await createEvent(tx, input);

  return { written: true, event };
}

// ---------------------------------------------------------------------------
// Everything else: validate the author thread, then the addressee — one hop
// up or down (§4.3), with the dead-target redirect to the main thread.

async function appendGeneric(tx: Tx, input: AppendInput): Promise<AppendResult> {
  let resolved: AppendInput = input;
  const { threadId, workspaceId } = input;

  let author: ThreadRow | null = null;

  if (threadId) {
    // No lock: a terminated author is legal (§4.3 — the log journals facts,
    // soft abort may append its tail), so there is nothing to serialize.
    const thread = await tx.thread.findUnique({
      where: { id: threadId },
      select: { id: true, workspaceId: true, parentId: true, status: true },
    });

    if (!thread) {
      throw new AppendError('thread_not_found', `Thread ${threadId} does not exist`);
    }

    if (thread.workspaceId !== workspaceId) {
      throw new AppendError('workspace_mismatch', `Thread ${threadId} belongs to another workspace`);
    }

    author = thread;
  }

  if (input.targetThreadId) {
    resolved = await resolveTarget(tx, input, author);
  } else if (input.type === THREAD_PROGRESS) {
    // thread.progress is addressed to the parent; derive it. The main thread
    // has no parent and nothing to report progress to.
    if (!author || author.parentId === null) {
      throw new AppendError('target_required', 'thread.progress requires a parent thread');
    }

    resolved = await resolveTarget(tx, { ...input, targetThreadId: author.parentId }, author);
  }

  const event = await createEvent(tx, resolved);

  return { written: true, event };
}

async function resolveTarget(tx: Tx, input: AppendInput, author: ThreadRow | null): Promise<AppendInput> {
  const targetThreadId = input.targetThreadId!;
  // Lock: serializes against a concurrent terminal — the event either lands
  // before the terminal in the log, or sees the thread terminated and is
  // redirected.
  const target = await lockThread(tx, targetThreadId);

  if (!target) {
    throw new AppendError('target_not_found', `Thread ${targetThreadId} does not exist`);
  }

  if (input.workspaceId !== target.workspaceId) {
    throw new AppendError('workspace_mismatch', `Thread ${targetThreadId} belongs to another workspace`);
  }

  if (target.status !== 'active') {
    // Dead addressee (§4.3): redirect to the workspace's main thread — the
    // user's system journal — so the fact is not lost (e.g. an OAuth callback
    // arriving after the auth thread was cascade-cancelled). The single
    // exception to the one-hop rule.
    const main = await tx.thread.findFirst({ where: { workspaceId: target.workspaceId, parentId: null } });

    if (!main) {
      throw new AppendError('no_main_thread', `Workspace ${target.workspaceId} has no main thread to redirect to`);
    }

    return {
      ...input,
      targetThreadId: main.id,
      payload: { ...input.payload, redirectedFromThreadId: targetThreadId } as JsonObject,
    };
  }

  // One hop: the addressee is the author's parent or direct child. Events
  // authored outside threads (threadId null, actor 'system' — web callbacks,
  // detectors) may address any thread of the workspace: there is no hierarchy
  // position to measure the hop from.
  if (author && target.parentId !== author.id && author.parentId !== target.id) {
    throw new AppendError('one_hop', `Thread ${targetThreadId} is neither parent nor direct child of ${author.id}`);
  }

  return input;
}
