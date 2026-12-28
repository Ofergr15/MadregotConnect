// @vitest-environment happy-dom
/** The saved feed page follows `route_area_cut` (lib/feed/feed-cache.ts): a page made under the other state is dropped, both ways. */
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { APP_VERSION } from '@/lib/version';
import { openBrowser, openFeed, run, SAVED, type World } from './helpers/feedPage';

const items = [run('mate-1', 'mate', 32), run('mine-1', 'me', 31)];
const saved = (cut?: true, on?: true) => JSON.stringify({ v: APP_VERSION, shape: 1, id: 'me|', at: Date.now(), items, cursor: 'c1', ...(cut ? { cut } : {}), ...(on ? { on } : {}) });
const says = (on: boolean) => ({ body: { features: { route_area_cut: on } } });
const FRESH = [run('mate-2', 'mate', 33)];

let w: World;
beforeEach(() => { w = openBrowser(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
/** What is kept on the device: how many runs, and the last answer that was read. */
const kept = () => { const s = JSON.parse(w.store.get(SAVED) ?? 'null'); return s && { runs: s.items.length, on: s.on === true }; };
const cache = () => import('@/lib/feed/feed-cache');

describe('reading the saved page', () => {
  it.each([[true, undefined, false], [false, true, false], [true, true, true], [false, undefined, true]] as const)(
    'switch %s, page made with it on: %s, shown: %s', async (now, cut, shown) => {
      w.store.set(SAVED, saved(cut));
      const got = (await cache()).readSavedFeedPage(now);
      expect(got?.items ?? null).toEqual(shown ? items : null);
      if (!shown) expect(kept()).toEqual(now ? { runs: 0, on: true } : null);
    });

  it('not read, and never read or off the last time: the page made with it off is shown as it is', async () => {
    w.store.set(SAVED, saved());
    expect((await cache()).readSavedFeedPage(null)?.items).toEqual(items);
    expect((await cache()).lastAreaCut()).toBe(false);
  });

  it('not read, on the last time: the maps of others are held on a page made with it off, my own is not, and the page stays saved', async () => {
    w.store.set(SAVED, saved(undefined, true));
    const got = (await cache()).readSavedFeedPage(null)!;
    expect(got.items.map((i) => i.activity?.routeHeld)).toEqual([true, undefined]);
    expect(w.store.get(SAVED)).not.toContain('routeHeld');
    expect((await cache()).releaseMaps(got.items)).toEqual(items);
  });

  it('not read: a page made with it on is shown as it is', async () => {
    w.store.set(SAVED, saved(true));
    expect((await cache()).readSavedFeedPage(null)?.items).toEqual(items);
  });

  it('a page from before this, with no state in it, counts as made with it off', async () => {
    const { v: _v, ...old } = JSON.parse(saved()); // no version stamp either: another release
    w.store.set(SAVED, JSON.stringify(old));
    expect((await cache()).readSavedFeedPage(true)).toBeNull();
  });
});

describe('the feed page', () => {
  it('went on: the saved page shows until the answer, then leaves the screen and the device, and the fresh one is saved with its state', async () => {
    w.store.set(SAVED, saved());
    const feed = await openFeed();
    expect(feed.cards()).toEqual(['mate-1:map', 'mine-1:map']);
    await w.answer('features', says(true));
    expect(feed.cards()).toEqual([]);
    expect(kept()).toEqual({ runs: 0, on: true });
    await w.answer('feed', { body: { items: FRESH, nextCursor: null, routesCut: true } });
    expect(feed.cards()).toEqual(['mate-2:map']);
    expect(JSON.parse(w.store.get(SAVED)!)).toMatchObject({ cut: true, on: true });
  });

  it('went off again: a page made with it on goes too', async () => {
    w.store.set(SAVED, saved(true, true));
    const feed = await openFeed();
    expect(feed.cards()).toEqual(['mate-1:map', 'mine-1:map']);
    await w.answer('features', says(false));
    expect(feed.cards()).toEqual([]);
    expect(w.store.has(SAVED)).toBe(false);
  });

  it.each([['an error', { status: 503, body: { features: {} } }], ['no answer for it', { body: { features: {} } }]])(
    'not read (%s), on the last time: the maps of others stay held until the fresh page, and the last answer is kept', async (_n, a) => {
      w.store.set(SAVED, saved(undefined, true));
      const feed = await openFeed();
      await w.answer('features', a);
      expect(feed.cards()).toEqual(['mate-1:held', 'mine-1:map']);
      await w.answer('feed', { body: { items: FRESH, nextCursor: null } });
      expect(feed.cards()).toEqual(['mate-2:map']);
      expect(kept()).toEqual({ runs: 1, on: true });
    });

  it('held, and the answer is off: the maps come back and the answer is kept', async () => {
    w.store.set(SAVED, saved(undefined, true));
    const feed = await openFeed();
    expect(feed.cards()).toEqual(['mate-1:held', 'mine-1:map']);
    await w.answer('features', says(false));
    expect(feed.cards()).toEqual(['mate-1:map', 'mine-1:map']);
    expect(kept()).toEqual({ runs: 2, on: false });
  });

  it('a feed that opened on a filter, and a failed read: the last answer is still kept with the next page saved', async () => {
    w.store.set(SAVED, saved(undefined, true));
    (await cache()).saveFeedPage(FRESH, null);
    expect(kept()).toEqual({ runs: 1, on: true });
  });

  it('the answer goes with the saved page: at sign-out, and for another person on the device', async () => {
    const c = await cache();
    w.store.set(SAVED, saved(undefined, true));
    c.readSavedFeedPage(null);
    c.clearSavedFeedPage();
    expect(c.lastAreaCut()).toBe(false);
    c.saveFeedPage(items, null);
    expect(kept()).toEqual({ runs: 2, on: false });
    c.noteAreaCut(true);
    expect(c.lastAreaCut()).toBe(true);
    w.store.set('athlete_id', 'next');
    expect(c.lastAreaCut()).toBe(false);
    c.saveFeedPage(items, null);
    expect(kept()).toEqual({ runs: 2, on: false });
    c.noteAreaCut(true);
    w.store.set('athlete_id', 'third');
    expect(c.readSavedFeedPage(null)).toBeNull();
    expect(w.store.has(SAVED)).toBe(false);
  });

  it('the fresh page came first: the switch changes nothing on the screen', async () => {
    w.store.set(SAVED, saved());
    const feed = await openFeed();
    await w.answer('feed', { body: { items: FRESH, nextCursor: null, routesCut: true } });
    await w.answer('features', says(true));
    expect(feed.cards()).toEqual(['mate-2:map']);
    expect(w.store.has(SAVED)).toBe(true);
  });

  it('back on the feed in the same visit: the page loaded in it stays, whatever it says about the switch', async () => {
    const feed = await openFeed();
    await w.answer('features', says(true));
    await w.answer('feed', { body: { items: FRESH, nextCursor: null } });
    feed.unmount();
    expect((await openFeed()).cards()).toEqual(['mate-2:map']);
  });

  it('the fresh page failed before the switch was known: no endless loading after the drop', async () => {
    w.store.set(SAVED, saved());
    const feed = await openFeed();
    await w.answer('feed', { status: 500, body: { error: 'x' } });
    await w.answer('features', says(true));
    expect(feed.cards()).toEqual([]);
    expect(feed.container.textContent).toContain('x');
  });
});

describe('the pages kept for the visit, one for each filter', () => {
  it('a page from before the switch went on is not shown again; one without a map of others is', async () => {
    const { cachedScope, rememberScope } = await import('@/lib/feed/scope-cache');
    rememberScope('all', null, items, null);
    rememberScope('all', 'mine', [items[1]], null);
    expect(cachedScope('all', null)?.items).toEqual(items);
    rememberScope('runs', null, FRESH, null, true);
    expect(cachedScope('all', null)).toBeNull();
    expect(cachedScope('all', 'mine')?.items).toHaveLength(1);
    expect(cachedScope('runs', null)?.items).toEqual(FRESH);
  });
});

describe('a held map', () => {
  it('keeps its place on the card, with no line in it', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    const { FeedCard } = await vi.importActual<typeof import('@/components/FeedCard')>('@/components/FeedCard');
    const card = (held: boolean) => {
      const item = { ...items[0], activity: { ...items[0].activity!, ...(held ? { routeHeld: true as const } : {}) } };
      const { container, unmount } = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
        <FeedCard item={item} commentCount={0} myAthleteId="me" isStaff={false} onComment={() => {}} />
      </NextIntlClientProvider>);
      const html = container.innerHTML;
      unmount();
      return html;
    };
    expect(card(false)).toContain('Route preview');
    expect(card(true)).not.toContain('Route preview');
    expect(card(true)).toContain('390 / 120');
  });
});
