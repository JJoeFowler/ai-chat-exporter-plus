import { describe, expect, it } from 'vitest';
import { HttpError } from '../../src/util/http';
import { fetchPicture, readCapped } from '../../src/util/picture-fetch';

/** A response that streams `chunks` with no Content-Length, as a server may. */
function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[i++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
  return new Response(body, { headers });
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('readCapped', () => {
  // The cap ran after the whole body was read, so a body with no (or a wrong)
  // Content-Length was buffered in full first.
  it('stops reading as soon as the body passes the cap', async () => {
    // Arrange: ten chunks of 100 bytes, and a counter of how many were pulled.
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(100));
      },
    });

    // Act: read with a cap of 250 bytes.
    const blob = await readCapped(new Response(body), 250);

    // Assert: refused after the third chunk, not after reading on forever.
    expect(blob).toBeNull();
    expect(pulled).toBeLessThanOrEqual(4);
  });

  it('reads a body within the cap whole', async () => {
    // Arrange / Act: two chunks under the cap.
    const blob = await readCapped(streamed([PNG, PNG]), 1000);

    // Assert: both chunks.
    expect(blob?.size).toBe(PNG.length * 2);
  });
});

describe('fetchPicture', () => {
  // Redirects were followed before the final URL was checked, and the sink
  // fetched with the user's cookies.
  it('asks for no cookies and no redirects', async () => {
    // Arrange: a fetch that records its options.
    let init: RequestInit | undefined;
    const fetchFn = (_url: string, i?: RequestInit) => {
      init = i;
      return Promise.resolve(streamed([PNG]));
    };

    // Act: read a picture.
    const read = await fetchPicture(fetchFn, 'https://images.openai.com/x');

    // Assert: omit, error, and a picture typed from its bytes.
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
    expect(read).toMatchObject({ mime: 'image/png' });
  });

  it('refuses a body past the cap whatever its Content-Length says, and one that is not a picture', async () => {
    // Arrange: a misleading Content-Length; an HTML page.
    const lying = () =>
      Promise.resolve(streamed([PNG, new Uint8Array(100)], { 'content-length': '5' }));
    const html = () => Promise.resolve(new Response('<html>Not found</html>'));

    // Act / Assert: too large, and not a picture.
    expect(await fetchPicture(lying, 'https://images.openai.com/x', { max: 50 })).toEqual({
      refused: 'too-large',
    });
    expect(await fetchPicture(html, 'https://images.openai.com/x')).toEqual({
      refused: 'not-a-picture',
    });
  });

  it('rejects an HTTP error as an HttpError, for the caller to try again or fall back', async () => {
    // Arrange: a 503.
    const down = () => Promise.resolve(new Response('', { status: 503 }));

    // Act / Assert: an HttpError with the status.
    await expect(fetchPicture(down, 'https://images.openai.com/x')).rejects.toBeInstanceOf(
      HttpError,
    );
  });
});
