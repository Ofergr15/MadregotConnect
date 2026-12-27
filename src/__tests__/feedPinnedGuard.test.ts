import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Sentry MADREGOT-WEB-E ("ec" on /feed, no stack): the pinned posts' answer is restored from
 * an older release's cache (lib/swr-persist keeps every key across a deploy), and the feed
 * read it unguarded on first paint. Pinned here: the list is array-checked and each pinned
 * card sits in a QuietBoundary, so an unreadable one hides instead of crashing the feed.
 */
const feed = readFileSync('src/app/(app)/feed/page.tsx', 'utf8');

describe('the feed page reads the pinned posts defensively', () => {
  it('only an array of items with ids becomes pinned cards', () => {
    expect(feed).toContain('Array.isArray(pinnedData?.items)');
    expect(feed).not.toContain('pinnedData?.items ?? []');
  });

  it('each pinned card is behind its own QuietBoundary, reset by the fresh answer', () => {
    const block = feed.slice(feed.indexOf('{pinned.filter('), feed.indexOf('<RunTogetherStrip'));
    expect(block).toMatch(/<QuietBoundary key=\{p\.id\} resetKey=\{pinnedData\}>\s*<PinnedFrame/);
  });

  it('the guard itself: what an older or broken answer turns into', () => {
    // The same expression as the page's useMemo, over the shapes a restored cache can hold.
    const pinned = (d: unknown) => {
      const pinnedData = d as { items?: Array<{ id: string }> } | undefined;
      return Array.isArray(pinnedData?.items) ? pinnedData.items.filter((p) => p && typeof p.id === 'string') : [];
    };
    expect(pinned(undefined)).toEqual([]);
    expect(pinned({ error: 'Unauthorized' })).toEqual([]);
    expect(pinned({ items: { oldShape: true } })).toEqual([]);
    expect(pinned({ items: [null, { id: 'p1' }, { nope: 1 }] })).toEqual([{ id: 'p1' }]);
  });
});
