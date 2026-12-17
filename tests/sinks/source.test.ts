import { describe, expect, it } from 'vitest';
import { failureReason, keepPrefetched, sourceBlob } from '../../src/sinks/source';
import { HttpError } from '../../src/util/http';

describe('sourceBlob', () => {
  it('reads text', async () => {
    expect(await (await sourceBlob({ kind: 'text', text: 'hi', mime: 'text/plain' })).text()).toBe(
      'hi',
    );
  });

  it('tries a file again after a dropped connection or a server error', async () => {
    const sleeps: number[] = [];
    const sleep = (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    };
    let calls = 0;
    const flaky = () => {
      calls++;
      if (calls === 1) return Promise.reject(new TypeError('Failed to fetch'));
      if (calls === 2) return Promise.resolve(new Response('', { status: 503 }));
      return Promise.resolve(new Response('bytes'));
    };
    const blob = await sourceBlob({ kind: 'url', url: 'https://x/1' }, flaky, { sleep });
    expect(await blob.text()).toBe('bytes');
    expect(sleeps).toEqual([1000, 2000]);

    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(
      sourceBlob({ kind: 'url', url: 'https://x/1' }, down, { sleep, retries: 2 }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('takes a file downloaded before once, without fetching it again', async () => {
    let fetched = 0;
    const fetchFn = () => {
      fetched++;
      return Promise.resolve(new Response('fresh'));
    };
    keepPrefetched('https://x/kept', new Blob(['kept']));
    expect(await (await sourceBlob({ kind: 'url', url: 'https://x/kept' }, fetchFn)).text()).toBe(
      'kept',
    );
    expect(fetched).toBe(0);
    expect(await (await sourceBlob({ kind: 'url', url: 'https://x/kept' }, fetchFn)).text()).toBe(
      'fresh',
    );
    expect(fetched).toBe(1);
  });

  // A restricted source (ChatGPT's search pictures) was fetched like any
  // other file: with cookies, following redirects, and saved whatever came back.
  it('reads a restricted source without cookies or redirects, and only as a picture', async () => {
    // Arrange: a fetch that records its options and answers with a PNG or an HTML page.
    const inits: (RequestInit | undefined)[] = [];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]);
    const fetchFn = (url: string, init?: RequestInit) => {
      inits.push(init);
      return Promise.resolve(new Response(url.endsWith('page') ? '<html></html>' : png));
    };

    // Act: read a picture and a page.
    const blob = await sourceBlob(
      { kind: 'url', url: 'https://images.openai.com/pic', restricted: true },
      fetchFn,
    );
    const page = sourceBlob(
      { kind: 'url', url: 'https://images.openai.com/page', restricted: true },
      fetchFn,
    );

    // Assert: no cookies, no redirects; the picture typed, the page refused.
    expect(inits[0]).toMatchObject({ credentials: 'omit', redirect: 'error' });
    expect(blob.type).toBe('image/png');
    await expect(page).rejects.toMatchObject({ reason: 'NOT_A_PICTURE' });
  });

  // A file kept by an ordinary read must never be handed to a restricted
  // write, which would skip the restricted rules.
  it('keeps restricted and ordinary downloads of one URL apart', async () => {
    // Arrange: an ordinary download kept for a URL.
    keepPrefetched('https://images.openai.com/same', new Blob(['ordinary']));
    let fetched = 0;
    const fetchFn = () => {
      fetched++;
      return Promise.resolve(new Response('<html></html>'));
    };

    // Act: read the URL as a restricted source.
    const read = sourceBlob(
      { kind: 'url', url: 'https://images.openai.com/same', restricted: true },
      fetchFn,
    );

    // Assert: fetched by the restricted rules (and refused), not taken from the kept file.
    await expect(read).rejects.toMatchObject({ reason: 'NOT_A_PICTURE' });
    expect(fetched).toBe(1);
  });

  it('turns an HTTP error into HttpError', async () => {
    const fetchFn = () => Promise.resolve(new Response('', { status: 403 }));
    await expect(sourceBlob({ kind: 'url', url: 'https://x/1' }, fetchFn)).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe('failureReason', () => {
  it.each([
    [new HttpError(404, 'u'), 'HTTP_404'],
    [new TypeError('Failed to fetch'), 'NETWORK_FAILED'],
    [new DOMException('quota', 'QuotaExceededError'), 'FILE_QuotaExceededError'],
    [new Error('odd'), 'odd'],
  ])('%s → %s', (error, reason) => {
    expect(failureReason(error)).toBe(reason);
  });
});
