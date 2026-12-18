import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasStoredPage, preferStored } from '@/lib/sw-page-strategy';

/**
 * Edge cases for the page-strategy choice. The reasoning behind it and the main
 * paths are pinned in swPageStrategy.test.ts; this file covers what that one
 * leaves open: the exact age limit, which bucket is read, a failed lookup, and
 * the choice being made afresh for every request.
 */

const URL_FEED = 'https://club.example/feed';
const NOW = Date.parse('2026-01-15T10:00:00Z');
const MAX_AGE_S = 1800;

const req = (url = URL_FEED) => new Request(url);

const agedPage = (ageS: number) =>
  new Response('page', { headers: { date: new Date(NOW - ageS * 1000).toUTCString() } });

/** Cache Storage with named buckets, each holding one response per URL. */
function stubBuckets(buckets: Record<string, Record<string, Response>>) {
  const open = vi.fn(async (name: string) => ({
    match: async (request: Request) => buckets[name]?.[request.url],
  }));
  vi.stubGlobal('caches', { open });
  return open;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('hasStoredPage: age limit', () => {
  it.each([
    ['one second under the limit', MAX_AGE_S - 1, true],
    ['exactly at the limit', MAX_AGE_S, false],
    ['one second over the limit', MAX_AGE_S + 1, false],
  ])('%s', async (_label, ageS, expected) => {
    stubBuckets({ pages: { [URL_FEED]: agedPage(ageS) } });
    expect(await hasStoredPage('pages', req(), MAX_AGE_S)).toBe(expected);
  });

  it('accepts an entry of any age when no limit is given', async () => {
    stubBuckets({ pages: { [URL_FEED]: agedPage(365 * 86_400) } });
    expect(await hasStoredPage('pages', req())).toBe(true);
  });

  it('treats a limit of 0 as a limit, not as "no limit"', async () => {
    stubBuckets({ pages: { [URL_FEED]: agedPage(0) } });
    expect(await hasStoredPage('pages', req(), 0)).toBe(false);
  });
});

describe('hasStoredPage: lookup', () => {
  it('reads only the bucket it was given, so an older build\'s page does not count', async () => {
    const open = stubBuckets({ 'pages--old': { [URL_FEED]: agedPage(10) }, 'pages--new': {} });
    expect(await hasStoredPage('pages--new', req(), MAX_AGE_S)).toBe(false);
    expect(open.mock.calls).toEqual([['pages--new']]);
    expect(await hasStoredPage('pages--old', req(), MAX_AGE_S)).toBe(true);
  });

  it('answers no when the bucket opens but the lookup fails', async () => {
    vi.stubGlobal('caches', {
      open: async () => ({ match: () => Promise.reject(new Error('InvalidStateError')) }),
    });
    await expect(hasStoredPage('pages', req(), MAX_AGE_S)).resolves.toBe(false);
  });

  it('leaves the stored body unread, so the strategy can still serve it', async () => {
    const page = agedPage(10);
    stubBuckets({ pages: { [URL_FEED]: page } });
    await hasStoredPage('pages', req(), MAX_AGE_S);
    expect(page.bodyUsed).toBe(false);
  });
});

describe('preferStored', () => {
  it('asks about the request being handled and returns the strategy\'s own response', async () => {
    const response = new Response('timed');
    const isStored = vi.fn(async (_request: Request) => true);
    const request = req();
    const handler = preferStored<{ request: Request }>({
      stored: { handle: async () => response },
      unstored: { handle: async () => new Response('patient') },
      isStored,
    });
    expect(await handler.handle({ request })).toBe(response);
    expect(isStored).toHaveBeenCalledTimes(1);
    expect(isStored.mock.calls[0][0]).toBe(request);
  });

  it('passes extra handler params to the patient strategy as the same object', async () => {
    const unstored = vi.fn(async (_params: { request: Request; event: string }) => new Response('x'));
    const params = { request: req(), event: 'fetch' };
    await preferStored<{ request: Request; event: string }>({
      stored: { handle: async () => new Response('unused') },
      unstored: { handle: unstored },
      isStored: async () => false,
    }).handle(params);
    expect(unstored.mock.calls[0][0]).toBe(params);
  });

  it('does not run the patient strategy after the timed one rejects', async () => {
    // The retry belongs to sw-page-retry.ts; a second one here would double it.
    const unstored = vi.fn(async () => new Response('patient'));
    const handler = preferStored<{ request: Request }>({
      stored: { handle: async () => { throw new Error('no-response'); } },
      unstored: { handle: unstored },
      isStored: async () => true,
    });
    await expect(handler.handle({ request: req() })).rejects.toThrow('no-response');
    expect(unstored).not.toHaveBeenCalled();
  });

  it('decides again on every request: patient, timed once stored, patient once expired', async () => {
    const bucket: Record<string, Response> = {};
    stubBuckets({ pages: bucket });
    const handler = preferStored<{ request: Request }>({
      stored: { handle: async () => new Response('timed') },
      unstored: { handle: async () => new Response('patient') },
      isStored: (request) => hasStoredPage('pages', request, MAX_AGE_S),
    });
    const open = async () => (await handler.handle({ request: req() })).text();

    expect(await open()).toBe('patient');
    bucket[URL_FEED] = agedPage(0);
    expect(await open()).toBe('timed');
    vi.setSystemTime(NOW + MAX_AGE_S * 1000);
    expect(await open()).toBe('patient');
  });
});
