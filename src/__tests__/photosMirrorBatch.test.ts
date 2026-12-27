import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * lib/photos/mirror.ts mirrorBatch, the cron's copy (Q-102): Drive's metadata for a photo
 * is read once per photo, however many sizes are copied (it was once per size, so up to
 * three reads per photo). What is copied, skipped and counted failed is unchanged.
 */
const storage = new Map<string, string>();
const uploads: string[] = [];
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
          await shardCall(path, 'down');
          const v = storage.get(path);
          return v == null ? { data: null, error: { message: 'not found' } } : { data: new Blob([v]), error: null };
        },
        upload: async (path: string, body: unknown) => {
          uploads.push(path);
          await shardCall(path, 'up');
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
  storage.clear(); uploads.length = 0; metaReads.length = 0; imageFetches.length = 0;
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

  it('#255: the 64 stand-in shards are read and written 8 at a time, every one still', async () => {
    // Enough photos for most of the 64 shards (these ids land in 46 of them).
    photoIds = ids(600);
    const { mirrorBatch, warmMirrorCache } = await import('@/lib/photos/mirror');
    const first = await mirrorBatch(Date.now() + 60_000);
    expect(first).toEqual({ copied: 600, failed: 0, remaining: 0 });
    expect(shardCalls.peak).toBeLessThanOrEqual(8);
    expect(shardCalls.peak).toBeGreaterThan(1);
    const shardsWritten = new Set(uploads.filter((p) => p.startsWith('lqip/')));
    expect(shardsWritten.size).toBeGreaterThan(40);
    // WEB-A: one save at the end of a run inside CHECKPOINT_MS, each shard written once.
    expect(shardCalls.up).toBe(shardsWritten.size);

    // The next run reads the whole record: one download per shard in use, as before, 8 at a time.
    Object.assign(shardCalls, { down: 0, up: 0, inFlight: 0, peak: 0 });
    expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: 0, failed: 0, remaining: 0 });
    expect(shardCalls.down).toBe(shardsWritten.size);
    expect(shardCalls.up).toBe(0);
    expect(shardCalls.peak).toBeLessThanOrEqual(8);

    // The warm-up: the 64 shards again (uncached in this test), 8 at a time.
    Object.assign(shardCalls, { down: 0, up: 0, inFlight: 0, peak: 0 });
    await warmMirrorCache([], Date.now() + 60_000);
    expect(shardCalls.down).toBe(64);
    expect(shardCalls.peak).toBeLessThanOrEqual(8);
  });

  // Sentry MADREGOT-WEB-A: the record's own reads and writes must not grow with the photos copied.
  const recordCalls = () => {
    const writes = uploads.filter((p) => p === 'flags.json' || p.startsWith('lqip/')).length;
    return { writes, reads: shardCalls.down };
  };

  it('WEB-A: the record costs the same storage calls for 60 photos as for 1,200', async () => {
    const { mirrorBatch } = await import('@/lib/photos/mirror');
    const run = async (n: number) => {
      storage.clear(); uploads.length = 0; Object.assign(shardCalls, { down: 0, up: 0, inFlight: 0, peak: 0 });
      photoIds = ids(n);
      expect(await mirrorBatch(Date.now() + 60_000)).toEqual({ copied: n, failed: 0, remaining: 0 });
      return recordCalls();
    };
    const small = await run(60);
    const large = await run(1200);
    // Every photo is still copied, one upload per size (the per-photo part is the files themselves).
    expect(uploads.filter((p) => p.startsWith('t/'))).toHaveLength(1200);
    // One flags write plus at most one write per shard (64), for either count.
    expect(small.writes).toBeLessThanOrEqual(65);
    expect(large.writes).toBeLessThanOrEqual(65);
    expect(large.reads).toBe(small.reads);
    // Same record content as before: every photo in the flags, every stand-in stored.
    const flags = JSON.parse(storage.get('flags.json')!);
    expect(flags.t).toHaveLength(1200);
    const lqip = [...storage.entries()].filter(([k]) => k.startsWith('lqip/')).reduce((a, [, v]) => a + Object.keys(JSON.parse(v)).length, 0);
    expect(lqip).toBe(1200);
  });

  it('WEB-A: a long run still saves mid-run, on the clock (a kill keeps what was copied)', async () => {
    const { mirrorBatch, CHECKPOINT_MS } = await import('@/lib/photos/mirror');
    photoIds = ids(60);
    // Each Date.now() call moves the clock on: CHECKPOINT_MS passes every few chunks.
    const real = Date.now;
    let t = real();
    const deadline = t + 1e9;
    vi.spyOn(Date, 'now').mockImplementation(() => (t += CHECKPOINT_MS / 4));
    try {
      expect(await mirrorBatch(deadline)).toEqual({ copied: 60, failed: 0, remaining: 0 });
    } finally { vi.restoreAllMocks(); }
    const flagWrites = uploads.filter((p) => p === 'flags.json').length;
    expect(flagWrites).toBeGreaterThan(1);
    expect(JSON.parse(storage.get('flags.json')!).t).toHaveLength(60);
  });
});
