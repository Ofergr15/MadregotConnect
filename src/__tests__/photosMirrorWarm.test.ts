import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sentry MADREGOT-WEB-A (cron/photos-mirror), the cache warm-up: after a run that copied
 * anything (which empties the 'photos-mirror' cache), every folder's lookup read its shards
 * again and signed its own paths — one createSignedUrls per folder, ~180 a run. Now the
 * warm-up hands every lookup the shards it has just read and signs in bulk; the links each
 * folder ends up with are the same.
 */

const storage = new Map<string, string>();
const calls = { sign: 0, signedPaths: 0, shardDownloads: 0, shardLookups: 0 };

// A real (in-memory) data cache, emptied by revalidateTag — like Next's, keyed by the arguments.
const caches: Array<Map<string, unknown>> = [];
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...a: unknown[]) => unknown, key: string[]) => {
    const memo = new Map<string, unknown>();
    caches.push(memo);
    return (...a: unknown[]) => {
      if (key[0] === 'photos-mirror-lqip-v2') calls.shardLookups++;
      const k = JSON.stringify(a);
      if (!memo.has(k)) memo.set(k, fn(...a));
      return memo.get(k);
    };
  },
  revalidateTag: () => { for (const m of caches) m.clear(); },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: {
      createBucket: async () => ({ error: { message: 'already exists' } }),
      from: () => ({
        download: async (path: string) => {
          if (path.startsWith('lqip/')) calls.shardDownloads++;
          const v = storage.get(path);
          return v == null ? { data: null, error: { message: 'not found' } } : { data: new Blob([v]), error: null };
        },
        upload: async (path: string, body: unknown) => {
          if (typeof body === 'string') storage.set(path, body);
          return { data: {}, error: null };
        },
        createSignedUrls: async (paths: string[]) => {
          calls.sign++;
          calls.signedPaths += paths.length;
          return { data: paths.map((p) => ({ path: p, signedUrl: `https://cdn/${p}?token`, error: null })), error: null };
        },
      }),
    },
  }),
}));
let photoIds: string[] = [];
vi.mock('@/lib/photos/drive-browse', () => ({
  FULL: 1600,
  THUMB: 480,
  listAllPhotoIds: async () => photoIds,
  listAllVideoIds: async () => [],
  driveThumbnails: () => async () => ({ body: new Response(new Uint8Array([1, 2, 3])).body!, type: 'image/jpeg' }),
}));

const { mirrorBatch, mirroredUrls, warmMirrorCache } = await import('@/lib/photos/mirror');
const { revalidateTag } = await import('next/cache');

/** `n` folders of 5 photos each, all copied (the first FULL_FOR_NEWEST with a viewer size too). */
async function library(n: number): Promise<string[][]> {
  storage.clear();
  const folders = Array.from({ length: n }, (_, f) => Array.from({ length: 5 }, (_, i) => `F${String(f).padStart(3, '0')}PHOTO${i}xx`));
  photoIds = folders.flat();
  await mirrorBatch(Date.now() + 60_000);
  revalidateTag('photos-mirror', { expire: 0 });
  return folders;
}

beforeEach(() => { Object.assign(calls, { sign: 0, signedPaths: 0, shardDownloads: 0, shardLookups: 0 }); });

describe('warmMirrorCache after a copy (the cache emptied)', () => {
  it('10 or 40 folders: two signing calls (the probe folder, then the rest in bulk), not one per folder', async () => {
    for (const n of [10, 40]) {
      const folders = await library(n);
      Object.assign(calls, { sign: 0, signedPaths: 0, shardDownloads: 0, shardLookups: 0 });
      expect(await warmMirrorCache(folders, Date.now() + 60_000)).toBe(n);
      expect(calls.sign).toBe(2);
      // Every path signed once: thumb + full per photo.
      expect(calls.signedPaths).toBe(n * 5 * 2);
      // The 64 shards read once by the warm-up; no folder looks them up again.
      expect(calls.shardDownloads).toBe(64);
      expect(calls.shardLookups).toBe(64);
    }
  });

  it('each folder gets exactly the links and stand-ins it gets when looked up alone', async () => {
    const folders = await library(12);
    await warmMirrorCache(folders, Date.now() + 60_000);
    const warmed = await Promise.all(folders.map((ids) => mirroredUrls(ids)));
    revalidateTag('photos-mirror', { expire: 0 });
    Object.assign(calls, { sign: 0, signedPaths: 0, shardDownloads: 0, shardLookups: 0 });
    const alone = [];
    for (const ids of folders) alone.push(await mirroredUrls(ids));
    expect(calls.sign).toBe(12); // what the warm-up used to cost: one per folder
    expect(warmed).toEqual(alone);
    expect(Object.keys(warmed[3].thumb)).toHaveLength(5);
    expect(Object.keys(warmed[3].full)).toHaveLength(5);
    expect(Object.keys(warmed[3].lqip)).toHaveLength(5);
  });

  it('a cache that still holds the links: nothing signed, as before', async () => {
    const folders = await library(8);
    await warmMirrorCache(folders, Date.now() + 60_000);
    Object.assign(calls, { sign: 0, signedPaths: 0, shardDownloads: 0, shardLookups: 0 });
    expect(await warmMirrorCache(folders, Date.now() + 60_000)).toBe(8);
    expect(calls.sign).toBe(0);
    expect(calls.shardDownloads).toBe(0);
  });

  it('a request outside the warm-up signs its own paths, as before', async () => {
    const folders = await library(3);
    Object.assign(calls, { sign: 0, signedPaths: 0, shardDownloads: 0, shardLookups: 0 });
    const r = await mirroredUrls(folders[1]);
    expect(calls.sign).toBe(1);
    expect(calls.signedPaths).toBe(10);
    expect(Object.keys(r.thumb)).toHaveLength(5);
  });
});
