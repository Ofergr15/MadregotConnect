import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * checkShoeAlert (lib/shoes.ts) against a small stateful fake: the stamps it writes are
 * read back by the next call, and activity reads honour the filter, order and page range.
 */

type Row = Record<string, any>;

const h = vi.hoisted(() => ({
  shoe: null as Record<string, any> | null,
  acts: [] as Record<string, any>[],
  actsError: null as unknown,
  orders: [] as string[],
  ranges: [] as [number, number][],
  updates: [] as { patch: Record<string, any>; id: unknown }[],
  notify: vi.fn(),
  flag: vi.fn(),
  hidden: vi.fn(),
}));

vi.mock('@/lib/push', () => ({ notifyAthlete: h.notify }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: h.flag, featureResolution: h.hidden }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const orders: string[] = [];
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => { filters.push([col, v]); return q; },
        order: (col: string) => { orders.push(col); return q; },
        maybeSingle: async () => {
          const hit = table === 'shoes' && h.shoe && filters.every(([c, v]) => h.shoe![c] === v);
          return { data: hit ? { ...h.shoe } : null, error: null };
        },
        range: async (from: number, to: number) => {
          h.orders = orders;
          h.ranges.push([from, to]);
          if (h.actsError) return { data: null, error: h.actsError };
          const rows = h.acts.filter((a) => filters.every(([c, v]) => a[c] === v));
          return { data: rows.slice(from, to + 1), error: null };
        },
        update: (patch: Row) => ({
          eq: async (_col: string, id: unknown) => {
            h.updates.push({ patch, id });
            Object.assign(h.shoe!, patch);
            return { error: null };
          },
        }),
      };
      return q;
    },
  }),
}));

import { checkShoeAlert } from '@/lib/shoes';

/** `native_shoes_hidden` turned off by a row: the shoes are back, and so is their alert. */
const SHOWN = { enabled: false, source: { scopeType: 'club', scopeId: '*', setBy: null, setAt: null } };
const NOW = new Date('2026-06-01T09:00:00.000Z');

const makeShoe = (over: Row = {}): Row => ({
  id: 's1', athlete_id: 'a1', name: 'Test Shoe', distance_limit_km: 100, alert_before_km: 20,
  retired: false, alerted_near_at: null, alerted_over_at: null, ...over,
});

let seq = 0;
/** One run per day, so nothing looks like a Garmin/Strava twin. */
const run = (km: number | null, over: Row = {}): Row => {
  const i = seq++;
  return {
    id: `r${i}`, shoe_id: 's1', athlete_id: 'a1', source: 'garmin', duration: 3000,
    start_time: new Date(Date.UTC(2020, 0, 1 + i, 6)).toISOString(),
    distance: km == null ? null : km * 1000, ...over,
  };
};

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  seq = 0;
  h.shoe = makeShoe();
  h.acts = [];
  h.actsError = null;
  h.orders = [];
  h.ranges = [];
  h.updates = [];
  h.notify.mockReset().mockResolvedValue(undefined);
  h.flag.mockReset().mockResolvedValue(false);
  h.hidden.mockReset().mockResolvedValue(SHOWN);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const push = (n = 0) => h.notify.mock.calls[n][0];

describe('checkShoeAlert: what is sent', () => {
  it('near the limit: stamps alerted_near_at and pushes the owner in both languages', async () => {
    h.acts = [run(50), run(35.4)];
    await checkShoeAlert('s1');
    expect(h.updates).toEqual([{ patch: { alerted_near_at: NOW.toISOString() }, id: 's1' }]);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(push()).toMatchObject({
      athleteId: 'a1', kind: 'shoe_limit', url: '/dashboard/profile', category: 'workouts',
    });
    expect(push().copy('en')).toEqual({ title: 'Your "Test Shoe" are nearing their limit 👟', body: '85 of 100 km' });
    expect(push().copy('he').body).toBe('85 ק״מ מתוך 100 ק״מ');
  });

  it('at the limit: stamps alerted_over_at and says it was reached', async () => {
    h.acts = [run(60), run(40)];
    await checkShoeAlert('s1');
    expect(h.updates).toEqual([{ patch: { alerted_over_at: NOW.toISOString() }, id: 's1' }]);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(push().copy('en').title).toBe('Your "Test Shoe" have hit their km limit 👟');
    expect(push().copy('he').title).toContain('הגיעו למגבלת הק״מ');
  });

  it.each([
    ['just below the near threshold', 79.9, 0],
    ['exactly on the near threshold', 80, 1],
  ])('%s', async (_name, km, pushes) => {
    h.acts = [run(km)];
    await checkShoeAlert('s1');
    expect(h.notify).toHaveBeenCalledTimes(pushes);
  });

  it('alert_before_km 0 means only at the limit, not the default 50', async () => {
    h.shoe = makeShoe({ alert_before_km: 0 });
    h.acts = [run(99)];
    await checkShoeAlert('s1');
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('counts only this shoe, and a run with no distance as 0', async () => {
    h.acts = [run(70), run(null), run(500, { shoe_id: 's2' })];
    await checkShoeAlert('s1');
    expect(h.notify).not.toHaveBeenCalled();
  });
});

describe('checkShoeAlert: each threshold once', () => {
  it('near, then over, then silence as the km grow', async () => {
    h.acts = [run(85)];
    await checkShoeAlert('s1');
    await checkShoeAlert('s1');
    expect(h.notify).toHaveBeenCalledTimes(1);

    h.acts.push(run(20));
    await checkShoeAlert('s1');
    h.acts.push(run(20));
    await checkShoeAlert('s1');
    expect(h.updates.map((u) => Object.keys(u.patch)[0])).toEqual(['alerted_near_at', 'alerted_over_at']);
    expect(h.notify).toHaveBeenCalledTimes(2);
  });

  it('a jump straight past the limit is not followed by a stale "nearing" push', async () => {
    h.acts = [run(79), run(30)];
    await checkShoeAlert('s1');
    h.acts.push(run(10));
    await checkShoeAlert('s1');
    expect(h.updates.map((u) => Object.keys(u.patch)[0])).toEqual(['alerted_over_at']);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });
});

describe('checkShoeAlert: shoes that never alert', () => {
  it('an unknown shoe and a retired one stop before the activities are read', async () => {
    h.acts = [run(500)];
    await checkShoeAlert('missing');
    h.shoe = makeShoe({ retired: true });
    await checkShoeAlert('s1');
    expect(h.ranges).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('a shoe with its own limit never reads the retire flag', async () => {
    await checkShoeAlert('s1');
    expect(h.flag).not.toHaveBeenCalled();
  });

  it('no limit: silent with the flag off or unreadable, 700 km with it on', async () => {
    h.shoe = makeShoe({ distance_limit_km: null, alert_before_km: null });
    h.acts = [run(400), run(301)];
    await checkShoeAlert('s1');
    h.flag.mockRejectedValueOnce(new Error('flags down'));
    await checkShoeAlert('s1');
    expect(h.notify).not.toHaveBeenCalled();

    h.flag.mockResolvedValue(true);
    await checkShoeAlert('s1');
    expect(h.flag).toHaveBeenLastCalledWith('shoe_retire_alert', 'a1');
    expect(push().copy('en').body).toContain('701 of 700 km');
  });
});

describe('checkShoeAlert: quiet while the app hides the shoes (item 157)', () => {
  it.each([
    ['nobody touched the switch', async () => ({ enabled: true, source: null })],
    ['the switch could not be read', async () => ({ enabled: false, source: null })],
    ['the read throws', async () => { throw new Error('flags down'); }],
  ])('%s: no push and no stamp, so the alert is still due when the shoes are back', async (_name, answer) => {
    h.acts = [run(120)];
    h.hidden.mockImplementation(answer);
    await checkShoeAlert('s1');
    expect(h.hidden).toHaveBeenCalledWith('native_shoes_hidden', 'a1');
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.updates).toEqual([]);
    h.hidden.mockReset().mockResolvedValue(SHOWN);
    await checkShoeAlert('s1');
    expect(h.notify).toHaveBeenCalledTimes(1);
  });
});

describe('checkShoeAlert: reading the runs', () => {
  it('pages past 1000 rows, in an order with a unique tiebreak', async () => {
    h.shoe = makeShoe({ distance_limit_km: 1100, alert_before_km: 0 });
    h.acts = Array.from({ length: 1100 }, () => run(1));
    await checkShoeAlert('s1');
    expect(h.ranges.slice(0, 2)).toEqual([[0, 999], [1000, 1999]]);
    expect(h.orders).toEqual(['start_time', 'id']);
    expect(push().copy('en').body).toContain('1100 of 1100 km');
  });

  it('a Garmin run and its Strava copy count once', async () => {
    const garmin = run(45);
    h.acts = [garmin, { ...garmin, id: 'copy', source: 'strava' }];
    await checkShoeAlert('s1');
    expect(h.notify).not.toHaveBeenCalled();
  });
});

describe('checkShoeAlert: best-effort', () => {
  it('a failed activity read resolves, logs, and neither stamps nor pushes', async () => {
    h.actsError = new Error('read failed');
    await expect(checkShoeAlert('s1')).resolves.toBeUndefined();
    expect(h.updates).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('shoes.mileage'));
  });

  it('a failed push resolves and is not retried on the next run', async () => {
    h.acts = [run(120)];
    h.notify.mockRejectedValueOnce(new Error('push down'));
    await expect(checkShoeAlert('s1')).resolves.toBeUndefined();
    await checkShoeAlert('s1');
    expect(h.notify).toHaveBeenCalledTimes(1);
  });
});
