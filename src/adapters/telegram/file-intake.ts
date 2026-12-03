// A file of an incoming Telegram message the bot could not take in. The
// message goes on without it (bot.ts): its text reaches the thread together
// with a record of the file that did not arrive (`filesNotReceived` of
// user.message), so the agent knows what the user tried to send, and the
// bot tells the user in plain words what happened. This module holds the
// two wordings and the download's one repeat.
//
// Why a file does not arrive: Telegram gives a bot only files up to 20 MB
// (the Bot API's getFile), and the download itself is a plain request to
// Telegram's file server, which the network fails now and then.

import { HttpError } from 'grammy';
import type { EventPayloads } from '../../core/event-types.ts';

export const TELEGRAM_DOWNLOAD_LIMIT_BYTES = 20 * 1024 * 1024;

const DOWNLOAD_RETRY_PAUSE_MS = 2000;

export class TelegramFileTooLargeError extends Error {
  constructor(sizeBytes: number) {
    super(`Telegram file is too large (${sizeBytes} bytes; limit ${TELEGRAM_DOWNLOAD_LIMIT_BYTES})`);
    this.name = 'TelegramFileTooLargeError';
  }
}

type FileNotReceived = NonNullable<EventPayloads['user.message']['filesNotReceived']>[number];

// "36,6 МБ", "820 КБ": the size as the bot's Russian reply names it.
function sizeRu(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);

  if (megabytes >= 1) {
    return `${megabytes.toFixed(1).replace('.', ',')} МБ`;
  }

  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

// The request got no answer: fetch's own failure (a TypeError) for the
// download, grammY's HttpError for the getFile call before it.
function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError || error instanceof HttpError;
}

// The file's bytes, asked for once more when the connection fails: the
// request goes past the bot's limiter, which repeats Bot API calls only.
export async function downloadTelegramFile(
  url: string,
  {
    fetch: request = fetch,
    sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  }: { fetch?: (url: string) => Promise<Response>; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Response> {
  try {
    return await request(url);
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }

    await sleep(DOWNLOAD_RETRY_PAUSE_MS);

    return request(url);
  }
}

// What the thread is told about the file (`entry`) and what the bot answers
// the user (`reply`). `name` is the name the user gave the document; a
// photo has none.
export function describeFileNotReceived(
  error: unknown,
  file: { name: string | null; storedName: string; sizeBytes: number | null },
): { entry: FileNotReceived; reply: string } {
  const message = error instanceof Error ? error.message : String(error);
  const size = file.sizeBytes === null ? '' : ` (${sizeRu(file.sizeBytes)})`;
  const subject = `${file.name ? `Файл «${file.name}»` : 'Фото'}${size}`;
  const entry = (reason: string): FileNotReceived => ({ originalFilename: file.storedName, sizeBytes: file.sizeBytes, reason });

  if (error instanceof TelegramFileTooLargeError) {
    return {
      entry: entry('Telegram gives a bot only files up to 20 MB'),
      reply: `${subject} до меня не дойдёт: Telegram отдаёт ботам файлы только до 20 МБ. Такой файл можно загрузить через консоль.`,
    };
  }

  if (isNetworkFailure(error)) {
    return {
      entry: entry(`the download from Telegram failed (${message})`),
      reply: `${subject} не удалось скачать из Telegram: сбой сети. Пришлите его, пожалуйста, ещё раз.`,
    };
  }

  return {
    entry: entry(message),
    reply: `${subject} не удалось принять: ${message}`,
  };
}
