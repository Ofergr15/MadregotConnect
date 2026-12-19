import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * lib/photos/mirror.ts mirrorBatch, the cron's copy (Q-102): Drive's metadata for a photo
 * is read once per photo, however many sizes are copied (it was once per size, so up to
 * three reads per photo). What is copied, skipped and counted failed is unchanged.
 */
const storage = new Map<string, string>();
const uploads: string[] = [];
const downloads: string[] = [];
/** Paths storage refuses to store (it answers an error, it doesn't throw). */
let refuse: RegExp | null = null;
const metaReads: string[] = [];
const imageFetches: Array<[string, number]> = [];
let photoIds: string[] = [];
let broken = new Set<string>();
// The stand-in shards (lqip/<n>.json): how many reads/writes, and the most at once (#255).
const shardCalls = { down: 0, up: 0, inFlight: 0, peak: 0 };
const shardCall = async (path: string, kind: 'down' | 'up') => {
  if (!path.startsWith('lqip/')) return;
  shardCalls[kind]++;
  shardCalls.inFlight++; shardCalls.peak = Math.max(shardCalls.peak, shardCalls.inFlight);
  await new Promise((r) => setTimeout(r, 1));
  shardCalls.inFlight--;
};

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: {
      createBucket: async () => ({ error: { message: 'already exists' } }),
      from: () => ({
        download: async (path: string) => {
          downloads.push(path);
          await shardCall(path, 'down');
          const v = storage.get(path);
          return v == null ? { data: null, error: { message: 'not found' } } : { data: new Blob([v]), error: null };
        },
        upload: async (path: string, body: unknown) => {
          uploads.push(path);
          await shardCall(path, 'up');
          if (refuse?.test(path)) return { data: null, error: { message: 'refused' } };
          if (typeof body === 'string') storage.set(path, body);
          return { data: {}, error: null };
        },
      }),
    },
  }),
}));
vi.mock('@/lib/photos/drive-browse', () => ({
  FULL: 1600,
  THUMB: 480,
  listAllPhotoIds: vi.fn(async () => photoIds),
  listAllVideoIds: vi.fn(async () => []),
  // A stub of the real one: the metadata read is memoized per file, each size is a fetch.
  driveThumbnails: (id: string) => {
    let meta: Promise<boolean> | null = null;
    return async (size: number) => {
      const ok = await (meta ??= (async () => { metaReads.push(id); return !broken.has(id); })());
      if (!ok) return null;
      imageFetches.push([id, size]);
      return { body: new Response(new Uint8Array([1, 2, 3])).body!, type: 'image/jpeg' };
    };
  },
}));

const ids = (n: number) => Array.from({ length: n }, (_, i) => `PHOTO${String(i).padStart(6, '0')}`);

beforeEach(() => {
  vi.resetModules(); refuse = null;
  storage.clear(); uploads.length = 0; downloads.length = 0; metaReads.length = 0; imageFetches.length = 0;
  broken = new Set(); photoIds = [];
  Object.assign(shardCalls, { down: 0, up: 0, inFlight: 0, peak: 0 });
});

describe('mirrorBatch', () => {
  it('N new photos: N metadata reads (was 3N), three sizes each', async () => {
    photoIds = ids(20);
    const { mirrorBatch } = await import('@/lib/photos/mirror');
    const r = await mirrorBatch(Date.now() + 60_000);
    expect(r).toEqual({ copied: 20, failed: 0, remaining: 0 });
    expect(metaReads).toHaveLength(20);
    expect(new Set(metaReads).size).toBe(20);
    expect(imageFetches).toHaveLength(60);
    for (const id of photoIds) expect(imageFetches.filter(([x]) => x === id).map(([, s]) => s)).toEqual([480, 24, 1600]);
    expect(uploads.filter((p) => p.startsWith('t/'))).toHaveLength(20);
    expect(uploads.filter((p) => p.startsWith('f/'))).toHaveLength(20);
    const flags = JSON.parse(storage.get('flags.json')!);
    expect(flags.t).toHaveLength(20);
    expect(flags.f).toHaveLength(20);
  });

  it('a photo Drive will not serve fails alone; the rest are copied; nothing left reads nothing', async () => {
    photoIds = ids(7);
    broken = new Set([photoIds[3]]);
    const { mirrorBatch } = await import('@/lib/photos/mirror');
    const r = await mirrorBatch(Date.now() + 60_000);
    expect(r).toEqual({ copied: 6, failed: 1, remaining: 1 });
    expect(metaReads).toHaveLength(7);
    const flags = JSON.parse(storage.get('flags.json')!);
    expect(flags.t).not.toContain(photoIds[3]);
    expect(flags.t).toHaveLength(6);

    // The next run: only the broken one is tried again, one read.
    metaReads.length = 0;
    const again = await mirrorBatch(Date.now() + 60_000);
    expect(again).toEqual({ copied: 0, failed: 1, remaining: 1 });
    expect(metaReads).toEqual([photoIds[3]]);

    // Fixed in Drive: copied, and a run with nothing to do reads nothing.
    broken = new Set();
    metaReads.length = 0;
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 1, failed: 0, remaining: 0 });
    metaReads.length = 0;
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 0, failed: 0, remaining: 0 });
    expect(metaReads).toEqual([]);
  });

  it('#331: 600 new photos write each shard once; the next run and the warm-up download no shard', async () => {
    // Enough photos for most of the 64 shards (these ids land in 46 of them).
    photoIds = ids(600);
    const { mirrorBatch, warmMirrorCache } = await import('@/lib/photos/mirror');
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 600, failed: 0, remaining: 0 });
    const shards = uploads.filter((p) => p.startsWith('lqip/'));
    expect(new Set(shards).size).toBeGreaterThan(40);
    // Was once per save (every 30 photos): hundreds.
    expect(shards).toHaveLength(new Set(shards).size);
    expect(shardCalls.peak).toBeLessThanOrEqual(8);
    expect(shardCalls.peak).toBeGreaterThan(1);
    expect(uploads.filter((p) => p === 'lqip-all.json')).toHaveLength(1);
    expect(Object.keys(JSON.parse(storage.get('lqip-all.json')!))).toHaveLength(600);
    expect(storage.get('lqip-pending.json')).toBe('{}');

    downloads.length = 0; uploads.length = 0;
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 0, failed: 0, remaining: 0 });
    await warmMirrorCache([], Date.now() + 60_000);
    // The record is three files however many photos there are (was 1 + 64, then 64 more);
    // the last is the warm-up's own flags read (uncached in this test).
    expect(downloads).toEqual(['flags.json', 'lqip-all.json', 'lqip-pending.json', 'flags.json']);
    expect(uploads).toEqual([]);
  });

  it('#331: without a bundle the shards are read once, 8 at a time, and the bundle written', async () => {
    photoIds = ids(600);
    const { mirrorBatch } = await import('@/lib/photos/mirror');
    await mirrorBatch(Date.now() + 60_000);
    const bundle = storage.get('lqip-all.json')!;
    storage.delete('lqip-all.json'); storage.delete('lqip-pending.json');
    Object.assign(shardCalls, { down: 0, up: 0, inFlight: 0, peak: 0 });
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 0, failed: 0, remaining: 0 });
    expect(shardCalls.down).toBeGreaterThan(40);
    expect(shardCalls.peak).toBeLessThanOrEqual(8);
    expect(JSON.parse(storage.get('lqip-all.json')!)).toEqual(JSON.parse(bundle));
    shardCalls.down = 0;
    await mirrorBatch(Date.now() + 60_000);
    expect(shardCalls.down).toBe(0);
  });

  it('#331: a run cut short, or a shard that did not save, is finished by the next run', async () => {
    photoIds = ids(1);
    const { mirrorBatch } = await import('@/lib/photos/mirror');
    refuse = /^lqip(\/|-all)/;
    await mirrorBatch(Date.now() + 60_000);
    expect(Object.keys(JSON.parse(storage.get('lqip-pending.json')!))).toEqual(photoIds);
    expect([...storage.keys()].sort()).toEqual(['flags.json', 'lqip-pending.json']);

    refuse = null;
    imageFetches.length = 0;
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 0, failed: 0, remaining: 0 });
    expect(imageFetches).toEqual([]); // saved, not fetched again
    const shard = [...storage.keys()].find((p) => p.startsWith('lqip/'))!;
    expect(Object.keys(JSON.parse(storage.get(shard)!))).toEqual(photoIds);
    expect(Object.keys(JSON.parse(storage.get('lqip-all.json')!))).toEqual(photoIds);
    expect(storage.get('lqip-pending.json')).toBe('{}');
  });
});
