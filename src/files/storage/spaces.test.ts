import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { S3Client } from '@aws-sdk/client-s3';
import { putStorageObject } from './spaces.ts';

// A server that takes any PutObject and remembers the bytes it was sent; the
// client under test talks to it instead of Spaces.
async function withStore(run: (client: S3Client, received: () => string) => Promise<void>): Promise<void> {
  const chunks: Buffer[] = [];
  const server = http.createServer((request, response) => {
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('error', () => {});
    request.on('end', () => response.end());
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  const client = new S3Client({
    region: 'test',
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    forcePathStyle: true,
    credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
  });

  try {
    await run(client, () => Buffer.concat(chunks).toString('latin1'));
  } finally {
    client.destroy();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

// The rejections nobody heard while `run` went on — each of them would have
// ended the process.
async function unheardRejections(run: () => Promise<void>): Promise<unknown[]> {
  const unheard: unknown[] = [];
  const listen = (reason: unknown) => unheard.push(reason);

  process.on('unhandledRejection', listen);

  try {
    await run();
    // A rejection is found unheard a turn of the loop after it happened.
    await sleep(50);
  } finally {
    process.off('unhandledRejection', listen);
  }

  return unheard;
}

test('spaces driver: a streamed body reaches the store whole', async () => {
  await withStore(async (client, received) => {
    const body = new PassThrough();

    body.end('the bytes of a file');

    await putStorageObject(client, { bucket: 'bucket', key: 'web/1/file.txt', body, contentLength: 19 });

    assert.match(received(), /the bytes of a file/);
  });
});

test('spaces driver: a body that fails midway fails the upload with its own error, and no rejection is left unheard', async () => {
  await withStore(async client => {
    const failure = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    const body = new PassThrough();

    body.write(Buffer.alloc(64 * 1024, 1));
    setTimeout(() => body.destroy(failure), 100);

    const unheard = await unheardRejections(async () => {
      await assert.rejects(putStorageObject(client, { bucket: 'bucket', key: 'web/1/cut.bin', body, contentLength: 5_000_000 }), error => error === failure);
    });

    assert.deepEqual(unheard, []);
  });
});

test('spaces driver: a body closed before its end fails the upload instead of leaving it waiting', async () => {
  await withStore(async client => {
    const body = new PassThrough();

    body.write(Buffer.alloc(1024, 1));
    setTimeout(() => body.destroy(), 100);

    const unheard = await unheardRejections(async () => {
      await assert.rejects(putStorageObject(client, { bucket: 'bucket', key: 'web/1/closed.bin', body, contentLength: 5_000_000 }), { code: 'ERR_STREAM_PREMATURE_CLOSE' });
    });

    assert.deepEqual(unheard, []);
  });
});

test('spaces driver: the signal cuts the upload of a stream', async () => {
  await withStore(async client => {
    const body = new PassThrough();
    const cut = new AbortController();

    body.write(Buffer.alloc(1024, 1));
    setTimeout(() => cut.abort(), 100);

    const unheard = await unheardRejections(async () => {
      await assert.rejects(putStorageObject(client, { bucket: 'bucket', key: 'web/1/cancelled.bin', body, contentLength: 5_000_000, signal: cut.signal }), { name: 'AbortError' });
    });

    assert.deepEqual(unheard, []);
  });
});
