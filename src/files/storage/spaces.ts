// The Spaces (S3-compatible) storage driver — port of v1 files/storage. The
// endpoint host is derived from the region; buckets are private, downloads go
// through short-lived presigned URLs. Selected by FILE_STORAGE=spaces (the
// default whenever SPACES_* are configured); see ../storage.ts.

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type PutObjectCommandInput,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PassThrough, Readable, finished } from 'node:stream';
import { config } from '../../config/index.ts';

export type StorageBody = PutObjectCommandInput['Body'];

const DEFAULT_PRESIGN_TTL_SECONDS = 900;

// SigV4 presigned URLs cannot outlive 7 days; Spaces enforces the same cap.
export const MAX_PRESIGN_TTL_SECONDS = 7 * 24 * 60 * 60;

export function getStorageBucket(): string {
  return config.spacesBucketName;
}

function createStorageClient(): S3Client {
  return new S3Client({
    region: config.spacesRegion,
    endpoint: `https://${config.spacesRegion}.digitaloceanspaces.com`,
    credentials: {
      accessKeyId: config.spacesAccessKeyId,
      secretAccessKey: config.spacesAccessKeySecret,
    },
  });
}

type UploadInput = {
  bucket: string;
  key: string;
  body: StorageBody;
  contentType?: string | null;
  contentLength?: number | null;
  cacheControl?: string | null;
  // Cuts the upload: the request is dropped.
  signal?: AbortSignal;
};

// A body that is a stream may fail midway: the client of an upload left, a
// download broke. The SDK is never shown that failure. It hashes a streamed
// body for the checksum it sends after it, and the promise of that hash,
// rejected by the failure of the stream, is awaited only at the stream's
// end: nobody hears it, and a rejection nobody hears ends a Node process.
// So the SDK reads a stream of its own, fed from the body: when the body
// fails, that stream closes without an error and the request is dropped,
// and the upload fails with the failure of the body itself.
function shieldBody(source: Readable): { body: Readable; cut: AbortSignal; failure: () => { error: unknown } | null; close: () => void } {
  const body = new PassThrough();
  const cut = new AbortController();
  let failure: { error: unknown } | null = null;

  // The readable side alone: a transform's writable side is its feeder's.
  finished(source, { writable: false }, error => {
    if (!error) {
      return;
    }

    failure = { error };
    cut.abort();
    close();
  });
  source.pipe(body);

  // Unpiped first: a chunk written into a closed stream would be an error of it.
  function close(): void {
    source.unpipe(body);
    body.destroy();
  }

  return { body, cut: cut.signal, failure: () => failure, close };
}

export async function uploadStorageObject(input: UploadInput) {
  return putStorageObject(createStorageClient(), input);
}

// The upload over a given client (the tests point one at a server of their own).
export async function putStorageObject(client: S3Client, input: UploadInput) {
  const shield = input.body instanceof Readable ? shieldBody(input.body) : null;
  const signals = [input.signal, shield?.cut].filter(signal => signal !== undefined);

  try {
    return await client.send(
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        Body: shield ? shield.body : input.body,
        ContentType: input.contentType ?? undefined,
        ContentLength: input.contentLength ?? undefined,
        CacheControl: input.cacheControl ?? undefined,
        ACL: 'private',
      }),
      { abortSignal: signals.length > 1 ? AbortSignal.any(signals) : signals[0] },
    );
  } catch (error) {
    const failure = shield?.failure();

    throw failure ? failure.error : error;
  } finally {
    // A request that failed on its own leaves the body half-read: nothing reads the rest.
    shield?.close();
  }
}

export async function deleteStorageObject(bucket: string, key: string): Promise<void> {
  await createStorageClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function getStorageObject(bucket: string, key: string): Promise<ReadableStream<Uint8Array>> {
  const result = await createStorageClient().send(new GetObjectCommand({ Bucket: bucket, Key: key }));

  if (!result.Body) {
    throw new Error(`Object "${key}" has no content`);
  }

  return result.Body.transformToWebStream();
}

// Size of a stored object in bytes, without fetching its content.
export async function getStorageObjectSize(bucket: string, key: string): Promise<number | null> {
  const head = await createStorageClient().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));

  return head.ContentLength ?? null;
}

export async function getStorageDownloadUrl(input: {
  bucket: string;
  key: string;
  filename?: string | null;
  expiresInSeconds?: number;
}): Promise<{ url: string; expiresAt: Date }> {
  const expiresInSeconds = input.expiresInSeconds ?? DEFAULT_PRESIGN_TTL_SECONDS;
  const command = new GetObjectCommand({
    Bucket: input.bucket,
    Key: input.key,
    ResponseContentDisposition: input.filename
      ? `attachment; filename*=UTF-8''${encodeURIComponent(input.filename)}`
      : undefined,
  });

  return {
    url: await getSignedUrl(createStorageClient(), command, { expiresIn: expiresInSeconds }),
    expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
  };
}
