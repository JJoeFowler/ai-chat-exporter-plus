import { HttpError, type FetchLike } from './http';
import { imageTypeOf } from './image-type';

/**
 * Reading a picture from a host the extension does not trust with anything
 * else: ChatGPT's search pictures on images.openai.com. The same rules hold
 * wherever it is read, on the chat page or by a sink (`FileSource` with
 * `restricted`): no cookies, no redirect followed (one to another host would
 * leave images.openai.com), at most `MAX_PICTURE_BYTES` read, and kept only
 * when its first bytes are a known image format.
 */

/** A picture is read only up to this size; past it, it is not saved. */
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
/** A picture that takes longer than this to read is given up on. */
export const PICTURE_TIMEOUT_MS = 15_000;

/** Why a picture that was answered is still not kept. */
export type PictureRefusal = 'too-large' | 'not-a-picture';

/** A picture read whole, with its type from its bytes; or why its answer was refused. */
export type PictureRead = { blob: Blob; mime: string } | { refused: PictureRefusal };

/**
 * The response's body as a Blob, read chunk by chunk and given up (the
 * request cancelled) as soon as it passes `max` bytes, whatever its
 * Content-Length said; null when it is too large or has no body.
 */
export async function readCapped(response: Response, max: number): Promise<Blob | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks as BlobPart[]);
}

/**
 * Reads the picture at `url` by the rules above. An HTTP error is an
 * `HttpError`, and a network failure, a redirect or the timeout rejects as
 * fetch does, so callers can tell a picture that could not be reached (try
 * again, or fall back) from an answer that is not a picture at all.
 */
export async function fetchPicture(
  fetchFn: FetchLike,
  url: string,
  { max = MAX_PICTURE_BYTES, timeoutMs = PICTURE_TIMEOUT_MS } = {},
): Promise<PictureRead> {
  const response = await fetchFn(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new HttpError(response.status, url);
  }
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel().catch(() => undefined);
    return { refused: 'too-large' };
  }
  const blob = await readCapped(response, max);
  if (!blob) return { refused: 'too-large' };
  const type = imageTypeOf(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
  if (!type) return { refused: 'not-a-picture' };
  return { blob: new Blob([blob], { type: type.mime }), mime: type.mime };
}
