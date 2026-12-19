import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';

/**
 * snapshotWeeklyKm against a small in-memory Supabase that really applies the filters, the
 * order and the 1000-row page, so a wrong window or a lost page changes the totals.
 */
type Row = Record<string, any>;

const db = vi.hoisted(() => ({
  athletes: [] as Row[],
  activities: [] as Row[],
  upserts: [] as { table: string; rows: Row[]; options: unknown }[],
  ors: [] as string[],
  activityReads: 0,
  /** Error for the nth activities read (0-based), if any. */
  activityError: (_read: number): unknown => null,
  upsertError: null as unknown,
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const isActivities = table === 'athlete_activities';
      let rows: Row[] = isActivities ? db.activities : table === 'athletes' ? db.athletes : [];
      const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return query; };
      const query: any = {
        select: () => query,
        eq: (c: string, v: unknown) => keep((r) => r[c] === v),
        in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
        gte: (c: string, v: string) => keep((r) => r[c] >= v),
        lt: (c: string, v: string) => keep((r) => r[c] < v),
        // Recorded, not applied: the JS filter behind it must hold on its own.
        or: (f: string) => { db.ors.push(f); return query; },
        order: (c: string) => { rows = [...rows].sort((a, b) => (a[c] < b[c] ? -1 : 1)); return query; },
        range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return query; },
        upsert: async (payload: Row[], options: unknown) => {
          if (db.upsertError) return { error: db.upsertError };
          db.upserts.push({ table, rows: payload, options });
          return { error: null };
        },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
          const error = isActivities ? db.activityError(db.activityReads++) : null;
          return Promise.resolve({ data: error ? null : rows, error }).then(resolve, reject);
        },
      };
      return query;
    },
  }),
}));

import { snapshotWeeklyKm } from '@/lib/weekly-snapshots';

const athlete = (id: string, over: Row = {}): Row => ({ id, group_id: 'g1', status: 'active', coach_id: COACH_ID, ...over });

let nextId = 0;
const run = (athlete_id: string, start_time: string, over: Row = {}): Row => ({
  id: String(nextId++).padStart(6, '0'), athlete_id, start_time, distance: 10_000, duration: 3000, activity_type: 'running', ...over,
});

/** The row written for one athlete and week. */
const written = (id: string, week: string) =>
  db.upserts.flatMap((u) => u.rows).find((r) => r.athlete_id === id && r.week_start === week);

beforeEach(() => {
  // A Wednesday: this activity week is Mon 2026-12-14, last week Mon 2026-12-07.
  vi.useFakeTimers({ now: new Date('2026-12-16T10:00:00Z') });
  nextId = 0;
  db.athletes = [athlete('a1')];
  db.activities = [];
  db.upserts = [];
  db.ors = [];
  db.activityReads = 0;
  db.activityError = () => null;
  db.upsertError = null;
});

afterEach(() => { vi.useRealTimers(); });

describe('snapshotWeeklyKm: totals', () => {
  it('writes one row per athlete per week, with that week\'s sums', async () => {
    db.athletes = [athlete('a1'), athlete('a2', { group_id: 'g2' })];
    db.activities = [
      run('a1', '2026-12-14T06:00:00+00:00', { distance: 10_000.4, duration: 3000.3 }),
      run('a1', '2026-12-15T06:00:00+00:00', { distance: 5_000.4, duration: 1500.3 }),
      run('a2', '2026-12-15T06:00:00+00:00', { distance: 8_000, duration: 2400 }),
      run('a1', '2026-12-09T06:00:00+00:00', { distance: 21_000, duration: 6000 }),
    ];

    expect(await snapshotWeeklyKm()).toEqual({ weeks: ['2026-12-14', '2026-12-07'], rows: 4 });
    // Summed first, rounded once: 15000.8 → 15001, 4500.6 → 4501.
    expect(written('a1', '2026-12-14')).toEqual({
      athlete_id: 'a1', group_id: 'g1', week_start: '2026-12-14',
      distance_m: 15_001, runs: 2, duration_s: 4501, updated_at: '2026-12-16T10:00:00.000Z',
    });
    expect(written('a2', '2026-12-14')).toMatchObject({ group_id: 'g2', distance_m: 8_000, runs: 1 });
    expect(written('a1', '2026-12-07')).toMatchObject({ distance_m: 21_000, runs: 1, duration_s: 6000 });
    expect(db.upserts).toHaveLength(2);
    for (const u of db.upserts) {
      expect(u.table).toBe('weekly_km_snapshots');
      expect(u.options).toEqual({ onConflict: 'athlete_id,week_start' });
    }
  });

  it('writes zeros for a week without runs, and null for an athlete without a group', async () => {
    db.athletes = [athlete('a1', { group_id: null })];
    await snapshotWeeklyKm(0);
    expect(written('a1', '2026-12-14')).toMatchObject({ group_id: null, distance_m: 0, runs: 0, duration_s: 0 });
  });

  it('counts runs only, keeping untyped legacy rows', async () => {
    db.activities = [
      run('a1', '2026-12-14T06:00:00+00:00', { activity_type: null }),
      run('a1', '2026-12-14T07:00:00+00:00', { activity_type: 'trail_running' }),
      run('a1', '2026-12-14T08:00:00+00:00', { activity_type: 'strength_training', distance: 0 }),
      run('a1', '2026-12-14T09:00:00+00:00', { activity_type: 'cycling', distance: 40_000 }),
    ];
    await snapshotWeeklyKm(0);
    expect(written('a1', '2026-12-14')).toMatchObject({ distance_m: 20_000, runs: 2 });
    expect(db.ors).toEqual([RUNS_ONLY_OR]);
  });

  it('reads numeric strings as numbers and missing values as zero', async () => {
    db.activities = [
      run('a1', '2026-12-14T06:00:00+00:00', { distance: '5000.5', duration: '1500' }),
      run('a1', '2026-12-15T06:00:00+00:00', { distance: null, duration: null }),
    ];
    await snapshotWeeklyKm(0);
    expect(written('a1', '2026-12-14')).toMatchObject({ distance_m: 5001, runs: 2, duration_s: 1500 });
  });

  it('counts every run of a week past the 1000-row page', async () => {
    db.activities = Array.from({ length: 1205 }, () => run('a1', '2026-12-15T06:00:00+00:00', { distance: 1000, duration: 300 }));
    await snapshotWeeklyKm(0);
    expect(written('a1', '2026-12-14')).toMatchObject({ distance_m: 1_205_000, runs: 1205 });
  });
});

describe('snapshotWeeklyKm: weeks', () => {
  it('cuts the week at Monday 00:00, both ends', async () => {
    db.activities = [
      run('a1', '2026-12-06T23:59:59+00:00', { distance: 1 }), // two weeks back
      run('a1', '2026-12-07T00:00:00+00:00', { distance: 10 }),
      run('a1', '2026-12-13T23:59:59+00:00', { distance: 100 }), // Sunday closes last week
      run('a1', '2026-12-14T00:00:00+00:00', { distance: 1000 }),
      run('a1', '2026-12-21T00:00:00+00:00', { distance: 10_000 }), // next week
    ];
    await snapshotWeeklyKm();
    expect(written('a1', '2026-12-07')).toMatchObject({ distance_m: 110, runs: 2 });
    expect(written('a1', '2026-12-14')).toMatchObject({ distance_m: 1000, runs: 1 });
  });

  it('goes back as many weeks as asked, across a year boundary', async () => {
    vi.setSystemTime(new Date('2027-01-06T10:00:00Z'));
    expect(await snapshotWeeklyKm(2)).toEqual({ weeks: ['2027-01-04', '2026-12-28', '2026-12-21'], rows: 3 });
  });

  it.each([
    ['2026-12-13T21:59:00Z', '2026-12-07'], // Sunday 23:59 in Israel
    ['2026-12-13T22:01:00Z', '2026-12-14'], // Monday 00:01 in Israel, still Sunday in UTC
  ])('at %s the current week is %s, by Israel\'s calendar', async (now, week) => {
    vi.setSystemTime(new Date(now));
    expect((await snapshotWeeklyKm(0)).weeks).toEqual([week]);
  });
});

describe('snapshotWeeklyKm: who is included', () => {
  it('takes active athletes of this club only', async () => {
    db.athletes = [athlete('a1'), athlete('gone', { status: 'removed' }), athlete('other', { coach_id: 'another-club' })];
    db.activities = [run('gone', '2026-12-14T06:00:00+00:00'), run('other', '2026-12-14T06:00:00+00:00')];
    expect((await snapshotWeeklyKm(0)).rows).toBe(1);
    expect(db.upserts.flatMap((u) => u.rows).map((r) => r.athlete_id)).toEqual(['a1']);
  });

  it('reads no activities and writes nothing when there are no active athletes', async () => {
    db.athletes = [];
    expect(await snapshotWeeklyKm()).toEqual({ weeks: ['2026-12-14', '2026-12-07'], rows: 0 });
    expect(db.activityReads).toBe(0);
    expect(db.upserts).toEqual([]);
  });
});

describe('snapshotWeeklyKm: failures', () => {
  it('a failed activities read throws and never overwrites the week with zeros', async () => {
    db.activities = [run('a1', '2026-12-14T06:00:00+00:00')];
    db.activityError = () => new Error('statement timeout');
    await expect(snapshotWeeklyKm()).rejects.toThrow('statement timeout');
    expect(db.upserts).toEqual([]);
  });

  it('a later week failing keeps the week already written', async () => {
    db.activities = [run('a1', '2026-12-14T06:00:00+00:00')];
    db.activityError = (read) => (read === 1 ? new Error('statement timeout') : null);
    await expect(snapshotWeeklyKm()).rejects.toThrow('statement timeout');
    expect(db.upserts).toHaveLength(1);
    expect(written('a1', '2026-12-14')).toMatchObject({ distance_m: 10_000, runs: 1 });
  });

  it('a failed write throws', async () => {
    db.upsertError = new Error('write refused');
    await expect(snapshotWeeklyKm()).rejects.toThrow('write refused');
  });
});
