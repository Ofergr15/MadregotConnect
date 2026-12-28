// @vitest-environment happy-dom
/**
 * With `route_area_cut` off, the saved feed page works as it did before it followed the switch: the same requests, the same
 * storage keys as many times each, the same bytes saved. The snapshot was written by this file on the code from before
 * (56aef351d). Uses nothing the older code doesn't have.
 */
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '@/lib/version';
import { openBrowser, openFeed, run, SAVED, type World } from './helpers/feedPage';

const NOW = new Date('2026-12-28T10:00:00Z');
const OFF = { body: { features: { route_area_cut: false } } };
const items = [run('mate-1', 'mate', 32), run('mine-1', 'me', 31)];
const saved = (v: string, cursor: string | null = 'c1') => JSON.stringify({ v, shape: 1, id: 'me|', at: NOW.getTime() - 60_000, items, cursor });

let w: World;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = openBrowser(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const seen = (cards: Array<string | null>) => ({
  asked: [...w.asked], storage: [...w.storage], cards, saved: w.store.get(SAVED)?.replace(`"v":"${APP_VERSION}"`, '"v":"now"'),
});

describe('the feed with the switch off, as before', () => {
  for (const [name, v] of [['this release', APP_VERSION], ['the release before', '0.0.1']]) {
    it(`opens on a page saved by ${name}, then takes the fresh one`, async () => {
      w.store.set(SAVED, saved(v));
      const feed = await openFeed();
      const first = { cards: feed.cards(), storage: [...w.storage] };
      await w.answer('features', OFF);
      const onSaved = feed.cards();
      await w.answer('feed', { body: { items: [run('mate-2', 'mate', 33), ...items], nextCursor: 'c2' } });
      expect({ first, onSaved, ...seen(feed.cards()) }).toMatchSnapshot();
    });
  }

  it('the switches were not read: the saved page stays as it is until the fresh one', async () => {
    w.store.set(SAVED, saved(APP_VERSION));
    const feed = await openFeed();
    const first = feed.cards();
    await w.answer('features', { status: 503, body: { features: {} } });
    const onSaved = feed.cards();
    await w.answer('feed', { body: { items, nextCursor: 'c2' } });
    expect({ first, onSaved, ...seen(feed.cards()) }).toMatchSnapshot();
  });

  it('opens with nothing saved', async () => {
    const feed = await openFeed();
    await w.answer('features', OFF);
    await w.answer('feed', { body: { items, nextCursor: null } });
    expect(seen(feed.cards())).toMatchSnapshot();
  });
});

describe('the server with the switch off, as before', () => {
  const key = 'k'.repeat(40);
  /** Counts every read; a runner's usual places come only after the switch. */
  const db = (reads: string[]) => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'is', 'gte', 'order', 'range', 'limit']) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => { reads.push(table); return Promise.resolve({ data: [], error: null }).then(ok); };
      return q;
    },
  }) as never;

  it('asks for the switch as often as before, and for nothing else', async () => {
    vi.stubEnv('ROUTE_AREA_KEY', key);
    const { clearHiddenAreas, loadRouteAreas } = await import('@/lib/privacy/hidden-areas');
    clearHiddenAreas();
    const reads: Record<string, string[]> = {};
    const mate = [{ id: 'r1', athleteId: 'mate' }];
    for (const [who, viewer, runs] of [
      ['staff', { athleteId: 'coach', isStaff: true }, mate],
      ['own runs only', { athleteId: 'mate', isStaff: false }, mate],
      ['a member', { athleteId: 'me', isStaff: false }, mate],
      ['a member again', { athleteId: 'me', isStaff: false }, mate],
      ['staff after', { athleteId: 'coach', isStaff: true }, mate],
    ] as const) {
      const areas = await loadRouteAreas(db(reads[who] = []), viewer, [...runs]);
      expect(areas.of('r1')).toBe('off');
      expect(Object.keys(areas)).toEqual(['of']);
    }
    expect(reads).toMatchSnapshot();
    vi.unstubAllEnvs();
  });
});
