import { describe, it, expect } from 'vitest';
import { PAGES_CACHE_NAME } from '@serwist/turbopack/worker';
import { PAGE_CACHES, pageCacheName, staleCacheKeys } from '@/lib/sw-caches';

// Companion to swCaches.test.ts, which pins the basic naming and pruning rules.
// This file covers the edges: staying in step with Serwist's own bucket names,
// build ids that resemble each other, and a whole sequence of deploys.

const bucketsOf = (build: string) => PAGE_CACHES.map((base) => pageCacheName(base, build));

describe('PAGE_CACHES', () => {
  it('matches the bucket names Serwist exports', () => {
    // sw.ts names its caches from PAGES_CACHE_NAME but prunes from PAGE_CACHES.
    // A rename upstream would leave old buckets behind with nothing failing.
    expect([...PAGE_CACHES].sort()).toEqual(Object.values(PAGES_CACHE_NAME).sort());
  });
});

describe('pageCacheName', () => {
  it('gives every base and build pair its own name', () => {
    const builds = ['a1b2c3d4', 'a1b2c3d', '2.41.504', '2.41.50'];
    const names = builds.flatMap(bucketsOf);
    expect(new Set(names).size).toBe(builds.length * PAGE_CACHES.length);
  });
});

describe('staleCacheKeys', () => {
  it.each([
    ['the old id is a prefix of the current one', '2.41.50', '2.41.504'],
    ['the current id is a prefix of the old one', '2.41.504', '2.41.50'],
    ['the ids differ only in case', 'ABC123', 'abc123'],
    ['the old id contains the separator', 'feat--x', 'x'],
    ['the current id contains the separator', 'x', 'feat--x'],
  ])('prunes only the old build when %s', (_label, old, current) => {
    expect(staleCacheKeys([...bucketsOf(old), ...bucketsOf(current)], current)).toEqual(bucketsOf(old));
  });

  it('prunes a page bucket whose build id is empty', () => {
    expect(staleCacheKeys(['pages--', 'pages-rsc--'], 'build2')).toEqual(['pages--', 'pages-rsc--']);
  });

  it('leaves a single-dash lookalike alone', () => {
    expect(staleCacheKeys(['pages-build1', 'pages-rsc-build1'], 'build2')).toEqual([]);
  });

  it('matches bucket names case-sensitively, as Cache Storage does', () => {
    expect(staleCacheKeys(['Pages', 'PAGES-RSC--build1'], 'build2')).toEqual([]);
  });

  it('returns the stale keys in the order given and does not change its input', () => {
    const keys = ['pages--b1', 'next-image', 'pages-rsc', 'pages--b2', 'pages-rsc-prefetch--b0'];
    const before = [...keys];
    expect(staleCacheKeys(keys, 'b2')).toEqual(['pages--b1', 'pages-rsc', 'pages-rsc-prefetch--b0']);
    expect(keys).toEqual(before);
  });

  it('leaves only the live build after a series of deploys, and then has nothing to do', () => {
    const assets = ['serwist-precache-v2-https://example.test/', 'next-image'];
    let held: string[] = [...assets, ...PAGE_CACHES];
    for (const build of ['b1', 'b2', 'b3']) {
      held = [...held, ...bucketsOf(build)];
      const stale = staleCacheKeys(held, build);
      held = held.filter((key) => !stale.includes(key));
      expect(held).toEqual([...assets, ...bucketsOf(build)]);
      expect(staleCacheKeys(held, build)).toEqual([]);
    }
  });
});
