// A file of a Telegram message that did not arrive: the one repeat of the
// download, what the thread is told and what the bot answers the user.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from 'grammy';
import { TelegramFileTooLargeError, describeFileNotReceived, downloadTelegramFile } from './file-intake.ts';

describe('downloadTelegramFile', () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
  };

  it('asks once more when the connection fails', async () => {
    let calls = 0;
    const response = new Response('content');

    const got = await downloadTelegramFile('https://example.test/file', {
      fetch: async () => {
        calls += 1;

        if (calls === 1) {
          throw new TypeError('fetch failed');
        }

        return response;
      },
      sleep,
    });

    assert.equal(got, response);
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [2000]);
  });

  it('gives the second failure to the caller', async () => {
    let calls = 0;

    await assert.rejects(
      downloadTelegramFile('https://example.test/file', {
        fetch: async () => {
          calls += 1;
          throw new TypeError('fetch failed');
        },
        sleep,
      }),
      /fetch failed/,
    );
    assert.equal(calls, 2);
  });

  it('does not repeat a request that failed otherwise', async () => {
    let calls = 0;

    await assert.rejects(
      downloadTelegramFile('https://example.test/file', {
        fetch: async () => {
          calls += 1;
          throw new Error('aborted');
        },
        sleep,
      }),
      /aborted/,
    );
    assert.equal(calls, 1);
  });

  it('returns an HTTP refusal as it is: the caller reads the status', async () => {
    const got = await downloadTelegramFile('https://example.test/file', {
      fetch: async () => new Response('no', { status: 404 }),
      sleep,
    });

    assert.equal(got.status, 404);
  });
});

describe('describeFileNotReceived', () => {
  it('a file over the limit: the limit and the other way in', () => {
    const { entry, reply } = describeFileNotReceived(new TelegramFileTooLargeError(36_626_713), {
      name: 'deck.pdf',
      storedName: 'deck.pdf',
      sizeBytes: 36_626_713,
    });

    assert.deepEqual(entry, { originalFilename: 'deck.pdf', sizeBytes: 36_626_713, reason: 'Telegram gives a bot only files up to 20 MB' });
    assert.equal(
      reply,
      'Файл «deck.pdf» (34,9 МБ) до меня не дойдёт: Telegram отдаёт ботам файлы только до 20 МБ. Такой файл можно загрузить через консоль.',
    );
  });

  it('a download the network failed: asks to send the file again', () => {
    const { entry, reply } = describeFileNotReceived(new TypeError('fetch failed'), {
      name: null,
      storedName: 'telegram-photo-17.jpg',
      sizeBytes: 412_000,
    });

    assert.deepEqual(entry, {
      originalFilename: 'telegram-photo-17.jpg',
      sizeBytes: 412_000,
      reason: 'the download from Telegram failed (fetch failed)',
    });
    assert.equal(reply, 'Фото (402 КБ) не удалось скачать из Telegram: сбой сети. Пришлите его, пожалуйста, ещё раз.');
  });

  it('a getFile call the network failed reads as a failed download too', () => {
    const error = new HttpError("Network request for 'getFile' failed!", new Error('socket hang up'));
    const { entry } = describeFileNotReceived(error, { name: 'a.txt', storedName: 'a.txt', sizeBytes: null });

    assert.equal(entry.reason, "the download from Telegram failed (Network request for 'getFile' failed!)");
  });

  it('any other failure is told as it is', () => {
    const { entry, reply } = describeFileNotReceived(new Error('Telegram did not return a file path'), {
      name: 'a.txt',
      storedName: 'a.txt',
      sizeBytes: null,
    });

    assert.equal(entry.reason, 'Telegram did not return a file path');
    assert.equal(reply, 'Файл «a.txt» не удалось принять: Telegram did not return a file path');
  });
});
