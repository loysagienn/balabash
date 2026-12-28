// The charter of a thread: the pinned text of its task. A thread has one;
// the agent of the thread writes it whole (`set_charter`,
// src/tree/thread-verbs.ts), every write is a thread.charter event of the
// thread and the newest one is in force. An agent that runs on turns and
// declares `turns.charter` reads it at the end of its instructions on every
// turn (src/harness/turn-port.ts) — unlike the transcript, it does not age.

import { THREAD_CHARTER } from './envelope.ts';
import { getLastThreadEvent } from './events.ts';

// The room of a charter, in characters: it rides in every request of the
// thread, so what does not have to stand there goes into files it names.
export const CHARTER_MAX_CHARS = 20_000;

export type Charter = {
  text: string;
  // The event that wrote it.
  seq: bigint;
};

// The charter in force; null — the thread has none yet.
export async function readCharter(threadId: string): Promise<Charter | null> {
  const event = await getLastThreadEvent(threadId, THREAD_CHARTER);
  const text = event?.payload.text;

  return event && typeof text === 'string' ? { text, seq: event.seq } : null;
}
