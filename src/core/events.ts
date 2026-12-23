// Read side of the event log: consumer cursor reads and the transcript
// formula (§5.2): транскрипт(T) = events authored in T ∪ events addressed
// to T, in global seq order.

import { Prisma } from '../../prisma-generated/client.ts';
import type { EventModel } from '../../prisma-generated/models.ts';
import { prisma } from '../db/client.ts';
import { createLiveHub, installLiveHub } from './live.ts';
import type { Event } from './contract.ts';
import { SESSION_EVENT_PREFIX, toEvent } from './envelope.ts';

type GetEventsAfterOptions = {
  types?: string[];
  limit?: number;
};

// Cursor read for consumers: events strictly after `afterSeq`, oldest first.
export async function getEventsAfter(
  afterSeq: bigint,
  { types, limit = 100 }: GetEventsAfterOptions = {},
): Promise<Event[]> {
  const rows = await prisma.event.findMany({
    where: {
      seq: { gt: afterSeq },
      ...(types !== undefined ? { type: { in: types } } : {}),
    },
    orderBy: { seq: 'asc' },
    take: limit,
  });

  return rows.map(toEvent);
}

// The newest seq of one event type, log-wide; null when none was ever
// written. Lets a consumer tell a stale fact from a live one (restart module).
export async function getLastEventSeq(type: string): Promise<bigint | null> {
  const row = await prisma.event.findFirst({
    where: { type },
    orderBy: { seq: 'desc' },
    select: { seq: true },
  });

  return row?.seq ?? null;
}

// The newest event of one type authored in a thread; null when the thread
// never wrote one. The coordinator's boot sweep reads the last session.state
// of a main thread with it.
export async function getLastThreadEvent(threadId: string, type: string): Promise<Event | null> {
  const row = await prisma.event.findFirst({
    where: { threadId, type },
    orderBy: { seq: 'desc' },
  });

  return row ? toEvent(row) : null;
}

// How many events of one type a thread authored whose payload carries the
// given value in the given field. The end of a Claude thread counts its
// automatic compactions with it.
export async function countThreadEvents(threadId: string, type: string, field: string, value: string): Promise<number> {
  return prisma.event.count({
    where: { threadId, type, payload: { path: [field], equals: value } },
  });
}

// Seconds since the last event was appended, by the database clock; null on
// an empty log. The restart module's quiet-window buffer reads this. The
// last event is the one with the greatest seq — one step of the primary
// key, whatever the size of the log.
export async function getLogQuietSeconds(): Promise<number | null> {
  const rows = await prisma.$queryRaw<Array<{ quiet: number | null }>>`
    SELECT EXTRACT(EPOCH FROM (now() - created_at))::float8 AS quiet FROM events ORDER BY seq DESC LIMIT 1`;

  return rows[0]?.quiet ?? null;
}

// What narrows one side of a thread's events: anything but the thread itself.
type SideWhere = Omit<Prisma.EventWhereInput, 'threadId' | 'targetThreadId'>;

// The events of a thread — the ones it authored and the ones addressed to
// it — in seq order, at most `take` from the end `order` starts at. Each
// side is read by its own index, (thread_id, seq) and (target_thread_id,
// seq), and the two are merged here. Asked for both sides in one WHERE,
// the database walks the whole log in seq order and drops every other
// thread's event on the way — a read that slows down as the log grows.
// A full page of the authored side bounds the addressed one: nothing past
// its last event can make the page, so the second read stops there instead
// of running through everything ever addressed to the thread.
// The two reads share one snapshot of the log: an event appended between
// them would otherwise show on one side with an older one of the other
// side missing, and a reader that keeps a cursor would step over it.
// Every read of both sides of a thread goes through here.
export async function readThreadSides(
  threadId: string,
  sides: { authored: SideWhere; addressed: SideWhere },
  order: 'asc' | 'desc',
  take?: number,
): Promise<EventModel[]> {
  const page = { orderBy: { seq: order }, ...(take !== undefined ? { take } : {}) };
  const [authored, addressed] = await prisma.$transaction(
    async tx => {
      const authored = await tx.event.findMany({ where: { ...sides.authored, threadId }, ...page });
      const edge = take !== undefined && authored.length >= take ? authored.at(-1)?.seq : undefined;
      const within = edge === undefined ? [] : [{ seq: order === 'asc' ? { lt: edge } : { gt: edge } }];
      const addressed = await tx.event.findMany({ where: { AND: [sides.addressed, { targetThreadId: threadId }, ...within] }, ...page });

      return [authored, addressed];
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const direction = order === 'asc' ? 1 : -1;
  const merged = [...authored, ...addressed].sort((a, b) => (a.seq === b.seq ? 0 : a.seq < b.seq ? -direction : direction));
  // An event that names the thread on both sides came from both reads.
  const rows = merged.filter((row, index) => index === 0 || row.seq !== merged[index - 1]!.seq);

  return take !== undefined ? rows.slice(0, take) : rows;
}

type TranscriptOptions = {
  afterSeq?: bigint;
  // Only events older than this seq: with `last`, a page of the transcript
  // read from the newest events back into history.
  beforeSeq?: bigint;
  limit?: number;
  // Return only the newest `last` events (still oldest-first) — the snapshot
  // shape run turns are built from.
  last?: number;
};

// The thread's transcript. Both sides of every inter-thread fact see it via
// this formula: the child authored it (threadId), the parent was addressed
// (targetThreadId) — each fact recorded exactly once. The session journal
// (session.*) is not part of it: a transcript is what a model reads of a
// thread, and the inner course of an SDK session is that session's own
// memory — it would only crowd the window (the console reads it through
// listThreadEvents).
export async function getTranscript(
  threadId: string,
  { afterSeq, beforeSeq, limit, last }: TranscriptOptions = {},
): Promise<Event[]> {
  const where = {
    NOT: { type: { startsWith: SESSION_EVENT_PREFIX } },
    ...(afterSeq !== undefined || beforeSeq !== undefined
      ? { seq: { ...(afterSeq !== undefined ? { gt: afterSeq } : {}), ...(beforeSeq !== undefined ? { lt: beforeSeq } : {}) } }
      : {}),
  };
  const sides = { authored: where, addressed: where };

  if (last !== undefined) {
    const rows = await readThreadSides(threadId, sides, 'desc', last);

    return rows.reverse().map(toEvent);
  }

  const rows = await readThreadSides(threadId, sides, 'asc', limit);

  return rows.map(toEvent);
}

type ListThreadEventsOptions = {
  // Older than seq, newest first (history paging).
  beforeSeq?: bigint;
  // Newer than seq, OLDEST first (the live tail of a chat). Exclusive with
  // beforeSeq.
  afterSeq?: bigint;
  // Only events of these types.
  types?: string[];
  limit?: number;
};

// The web window's feed: the same WHERE as the transcript formula (authored
// in the thread OR addressed to it), but the events come WHOLE — payload as
// stored, nothing prepared or trimmed for a model context. Newest first,
// cursor-paginated by the global seq: pass the smallest seen seq as
// beforeSeq to continue into older events. seq is unique and follows insert
// order, so equal createdAt timestamps still page deterministically — no
// duplicates, no gaps at page boundaries.
export async function listThreadEvents(
  threadId: string,
  { beforeSeq, afterSeq, types, limit = 100 }: ListThreadEventsOptions = {},
): Promise<Event[]> {
  const where = {
    ...(types !== undefined ? { type: { in: types } } : {}),
    ...(beforeSeq !== undefined ? { seq: { lt: beforeSeq } } : {}),
    ...(afterSeq !== undefined ? { seq: { gt: afterSeq } } : {}),
  };
  const rows = await readThreadSides(threadId, { authored: where, addressed: where }, afterSeq !== undefined ? 'asc' : 'desc', limit);

  return rows.map(toEvent);
}

// Recall for the pull tools (§5.2): one event by global seq, visible only
// inside its own workspace.
export async function getWorkspaceEvent(workspaceId: string, seq: bigint): Promise<Event | null> {
  const row = await prisma.event.findFirst({ where: { workspaceId, seq } });

  return row ? toEvent(row) : null;
}

// The seqs of the workspace's events with these stable ids, by id: how a
// reference kept as an event id (the refs of a thread summary) becomes a
// position in the log. An id that names no event of the workspace is absent.
export async function getWorkspaceEventSeqs(workspaceId: string, ids: string[]): Promise<Map<string, bigint>> {
  if (!ids.length) {
    return new Map();
  }

  const rows = await prisma.event.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, seq: true } });

  return new Map(rows.map(row => [row.id, row.seq]));
}

type GetWorkspaceEventsOptions = {
  beforeSeq?: bigint;
  limit?: number;
};

// Paginated feed for the web UI: the workspace's events, newest first.
export async function getWorkspaceEvents(
  workspaceId: string,
  { beforeSeq, limit = 50 }: GetWorkspaceEventsOptions = {},
): Promise<Event[]> {
  const rows = await prisma.event.findMany({
    where: {
      workspaceId,
      ...(beforeSeq !== undefined ? { seq: { lt: beforeSeq } } : {}),
    },
    orderBy: { seq: 'desc' },
    take: limit,
  });

  return rows.map(toEvent);
}

// The live tail over the real log (src/core/live.ts): one hub per process,
// reading with the cursor reads above. Installed here, not in live.ts, so
// append.ts → live.ts never pulls the database module into a cycle.
installLiveHub(() =>
  createLiveHub({
    readAfter: (seq, limit) => getEventsAfter(seq, { limit }),
    headSeq: async () => {
      const { _max } = await prisma.event.aggregate({ _max: { seq: true } });

      return _max.seq ?? 0n;
    },
  }),
);
