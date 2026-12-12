// A promise rejected with nobody listening. Node's answer is to end the
// process, and with it every turn in flight; a running app journals the
// rejection instead — a system.exception of the installation, which the
// console shows in the bell and in the log of the System screen — and goes
// on: the work that lost its promise has failed, the rest has not.

import { inspect } from 'node:util';
import { appendEvent } from '../core/append.ts';
import { SYSTEM_EXCEPTION } from '../core/envelope.ts';

const ERROR_MAX = 2000;

// A rejection that repeats (a timer whose every tick fails) must not fill
// the log: this many events in a window, the rest counted and named by the
// next event that is journaled.
const WINDOW_MS = 60_000;
const WINDOW_EVENTS = 5;

// The token of a Telegram bot, as the errors of its requests carry it in the
// address they name: the log is read in the console, a token is not.
const BOT_TOKEN = /\d{6,}:[A-Za-z0-9_-]{30,}/g;

// What was rejected, as a text: an error with its stack and its own fields
// (`code: 'ECONNRESET'`), anything else as Node would print it.
export function rejectionText(reason: unknown): string {
  const text = typeof reason === 'string' ? reason : inspect(reason, { depth: 2, breakLength: 120 });

  return text.replace(BOT_TOKEN, '<telegram bot token>');
}

// The listener of `unhandledRejection` over a given way of journaling; the
// first line of the event's error is what the bell shows.
export function createRejectionReporter(journal: (error: string) => Promise<void>, now: () => number = Date.now): (reason: unknown) => void {
  let windowStart = Number.NEGATIVE_INFINITY;
  let journaled = 0;
  let skipped = 0;

  return reason => {
    const text = rejectionText(reason);

    console.error(`[app] unhandled promise rejection (the process goes on): ${text}`);

    if (now() - windowStart >= WINDOW_MS) {
      windowStart = now();
      journaled = 0;
    }

    if (journaled >= WINDOW_EVENTS) {
      skipped += 1;

      return;
    }

    journaled += 1;

    const before = skipped ? ` (${skipped} more before it were not journaled)` : '';

    skipped = 0;

    journal(`Unhandled promise rejection${before}: ${text}`.slice(0, ERROR_MAX)).catch((error: unknown) => {
      console.error('[app] failed to journal an unhandled rejection:', error);
    });
  };
}

export function journalUnhandledRejections(): void {
  process.on(
    'unhandledRejection',
    createRejectionReporter(async error => {
      await appendEvent({
        type: SYSTEM_EXCEPTION,
        actor: 'system',
        workspaceId: null,
        payload: { scope: 'unhandled-rejection', error },
      });
    }),
  );
}
