import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const accessToken = vi.fn<() => Promise<string | null>>();
vi.mock('@/lib/auth/bearer-headers', () => ({ accessToken: () => accessToken() }));

import {
  addComment, createPost, deleteComment, deletePost, fetchComments, fetchFeed, fetchFeedItem,
  fetchFeedItemByActivity, fetchLikers, toggleLike, updateFeedItem, uploadMedia,
} from '@/lib/feed-client';

// The first-page prime and the "200 without a list" crash have their own files:
// feedPrime.test.ts and feedPageShape.test.ts.

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const answer = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

/** The one request the call made. */
function sent() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init = {}] = fetchMock.mock.calls[0];
  return {
    url: new URL(url, 'https://club.test'),
    rawUrl: url,
    method: init.method ?? 'GET',
    headers: init.headers as Record<string, string>,
    body: init.body,
  };
}

beforeEach(() => {
  accessToken.mockReset().mockResolvedValue('tok');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

// An id that would change the path or query if it were not encoded.
const ODD_ID = 'a/b?c&d';
const ODD_ENC = 'a%2Fb%3Fc%26d';
const media = [{ path: 'p/1.jpg', url: 'https://img.test/1.jpg', w: 10, h: 20 }];

const calls: Array<{
  name: string;
  run: () => Promise<unknown>;
  method: string;
  url: string;
  body?: unknown;
}> = [
  { name: 'toggleLike (bare toggle)', run: () => toggleLike('i1'), method: 'POST', url: '/api/feed/like', body: { itemId: 'i1' } },
  { name: 'toggleLike (like)', run: () => toggleLike('i1', true), method: 'POST', url: '/api/feed/like', body: { itemId: 'i1', liked: true } },
  // `false` must travel: dropped, the server would flip the state instead of setting it.
  { name: 'toggleLike (unlike)', run: () => toggleLike('i1', false), method: 'POST', url: '/api/feed/like', body: { itemId: 'i1', liked: false } },
  { name: 'fetchLikers', run: () => fetchLikers(ODD_ID), method: 'GET', url: `/api/feed/likes?itemId=${ODD_ENC}` },
  { name: 'fetchComments', run: () => fetchComments(ODD_ID), method: 'GET', url: `/api/feed/comments?itemId=${ODD_ENC}` },
  { name: 'addComment', run: () => addComment('i1', 'כל הכבוד "!"'), method: 'POST', url: '/api/feed/comments', body: { itemId: 'i1', body: 'כל הכבוד "!"' } },
  { name: 'deleteComment', run: () => deleteComment(ODD_ID), method: 'DELETE', url: `/api/feed/comments?id=${ODD_ENC}` },
  { name: 'createPost', run: () => createPost('hi', media), method: 'POST', url: '/api/feed/posts', body: { body: 'hi', media } },
  { name: 'deletePost', run: () => deletePost(ODD_ID), method: 'DELETE', url: `/api/feed/posts?id=${ODD_ENC}` },
  { name: 'fetchFeedItemByActivity', run: () => fetchFeedItemByActivity(ODD_ID), method: 'GET', url: `/api/feed/items/${ODD_ENC}?by=activity` },
  { name: 'fetchFeedItem', run: () => fetchFeedItem(ODD_ID), method: 'GET', url: `/api/feed/items/${ODD_ENC}` },
  {
    name: 'updateFeedItem',
    run: () => updateFeedItem(ODD_ID, { tag: null, hiddenFields: [], visibility: 'private' }),
    method: 'PATCH',
    url: `/api/feed/items/${ODD_ENC}`,
    // Clearing a tag / the hidden stats is an explicit null / [], not an absent key.
    body: { tag: null, hiddenFields: [], visibility: 'private' },
  },
];

describe.each(calls)('$name', ({ run, method, url, body }) => {
  it('sends the request with the session token and returns the answer', async () => {
    answer({ marker: 42 });
    await expect(run()).resolves.toEqual({ marker: 42 });
    const req = sent();
    expect(req.rawUrl).toBe(url);
    expect(req.method).toBe(method);
    expect(req.headers.Authorization).toBe('Bearer tok');
    if (body === undefined) {
      expect(req.body).toBeUndefined();
    } else {
      expect(req.headers['Content-Type']).toBe('application/json');
      expect(JSON.parse(String(req.body))).toEqual(body);
    }
  });

  it('makes no request when signed out', async () => {
    accessToken.mockResolvedValue(null);
    await expect(run()).rejects.toThrow('NOT_SIGNED_IN');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws the server's error", async () => {
    answer({ error: 'blocked' }, 403);
    await expect(run()).rejects.toThrow('blocked');
  });
});

describe('failed answers', () => {
  it('names the status when the error body is not JSON', async () => {
    fetchMock.mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(fetchComments('i1')).rejects.toThrow('Request failed (502)');
  });

  it('names the status when the JSON carries no error text', async () => {
    answer({ error: '' }, 500);
    await expect(fetchComments('i1')).rejects.toThrow('Request failed (500)');
  });

  it('passes a network failure through', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchComments('i1')).rejects.toThrow('Failed to fetch');
  });
});

describe('fetchFeed', () => {
  const params = () => Object.fromEntries(sent().url.searchParams);

  it('asks for 15 unfiltered items by default', async () => {
    answer({ items: [], nextCursor: null });
    await expect(fetchFeed()).resolves.toEqual({ items: [], nextCursor: null });
    expect(sent().url.pathname).toBe('/api/feed');
    expect(params()).toEqual({ limit: '15' });
  });

  it('sends every filter, encoded', async () => {
    answer({ items: [], nextCursor: null });
    // An unencoded + in a timestamp cursor would reach the server as a space.
    const cursor = '2026-01-02T03:04:05+00:00';
    await fetchFeed(cursor, 20, ['post', 'announcement'], 'academy', 'ath-1');
    expect(params()).toEqual({ limit: '20', cursor, types: 'post,announcement', squad: 'academy', athlete: 'ath-1' });
  });

  it('leaves empty filters out', async () => {
    answer({ items: [], nextCursor: null });
    await fetchFeed('', 20, [], '', null);
    expect(params()).toEqual({ limit: '20' });
  });

  it('reads a missing cursor as the last page', async () => {
    answer({ items: [{ id: 'a' }] });
    await expect(fetchFeed()).resolves.toEqual({ items: [{ id: 'a' }], nextCursor: null });
  });

  it.each([
    ['null', null],
    ['items that is not a list', { items: {} }],
  ])('rejects %s', async (_name, body) => {
    answer(body);
    await expect(fetchFeed()).rejects.toThrow('no feed page');
  });
});

describe('uploadMedia', () => {
  const original = () => new File(['original'], 'IMG_1.heic', { type: 'image/heic' });

  /** A browser that decodes to `width`x`height`; `encoded` is what the canvas produces. */
  function browser(width: number, height: number, opts: { encoded?: Blob | null; context?: boolean } = {}) {
    const { encoded = new Blob(['small'], { type: 'image/jpeg' }), context = true } = opts;
    const drawImage = vi.fn();
    const close = vi.fn();
    const toBlob = vi.fn((cb: (b: Blob | null) => void) => cb(encoded));
    const canvas = { width: 0, height: 0, getContext: () => (context ? { drawImage, fillRect: vi.fn(), fillStyle: "" } : null), toBlob };
    const bitmap = { width, height, close };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    vi.stubGlobal('document', { createElement: () => canvas });
    return { drawImage, close, toBlob, canvas, bitmap };
  }

  async function upload(file = original()) {
    answer({ media: media[0] });
    await expect(uploadMedia(file)).resolves.toEqual(media[0]);
    const req = sent();
    const form = req.body as FormData;
    const part = form.get('file') as File;
    return { req, part, text: await part.text(), w: form.get('w'), h: form.get('h') };
  }

  it('shrinks a landscape photo to a 1600px long edge and uploads the JPEG', async () => {
    const b = browser(4000, 3000);
    const { req, part, text, w, h } = await upload();
    expect(req.rawUrl).toBe('/api/feed/media');
    expect(req.method).toBe('POST');
    // No Content-Type: the browser must set the multipart boundary itself.
    expect(req.headers).toEqual({ Authorization: 'Bearer tok' });
    expect([w, h]).toEqual(['1600', '1200']);
    expect([b.canvas.width, b.canvas.height]).toEqual([1600, 1200]);
    expect(b.drawImage).toHaveBeenCalledWith(b.bitmap, 0, 0, 1600, 1200);
    expect(b.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.82);
    expect(b.close).toHaveBeenCalledTimes(1);
    expect([part.name, part.type, text]).toEqual(['photo.jpg', 'image/jpeg', 'small']);
  });

  it('measures the long edge of a portrait photo by its height', async () => {
    browser(3000, 4000);
    expect(await upload()).toMatchObject({ w: '1200', h: '1600' });
  });

  it('never enlarges a small photo', async () => {
    browser(800, 600);
    expect(await upload()).toMatchObject({ w: '800', h: '600' });
  });

  it('uploads the original, unsized, when the browser cannot decode it', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('cannot decode'); }));
    const { part, text, w, h } = await upload();
    expect([part.type, text, w, h]).toEqual(['image/heic', 'original', null, null]);
  });

  it('uploads the original at its own size when there is no canvas context', async () => {
    browser(4000, 3000, { context: false });
    const { part, text, w, h } = await upload();
    expect([part.type, text, w, h]).toEqual(['image/heic', 'original', '4000', '3000']);
  });

  it('uploads the original when the canvas cannot encode', async () => {
    browser(4000, 3000, { encoded: null });
    const { part, text } = await upload();
    expect([part.type, text]).toEqual(['image/heic', 'original']);
  });

  it('labels a file of unknown type as JPEG', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    const { part } = await upload(new File(['original'], 'photo'));
    expect(part.type).toBe('image/jpeg');
  });

  it("throws the server's error", async () => {
    browser(800, 600);
    answer({ error: 'youth_photo_format' }, 415);
    await expect(uploadMedia(original())).rejects.toThrow('youth_photo_format');
  });

  it('makes no request when signed out', async () => {
    browser(800, 600);
    accessToken.mockResolvedValue(null);
    await expect(uploadMedia(original())).rejects.toThrow('NOT_SIGNED_IN');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
