import { describe, expect, it, vi } from 'vitest';
import { buildOwnLoad, buildOwnNights, buildOwnSleep, longestWord, weekWord, type LoadRun } from '@/lib/load-sleep/model';
import { addDaysToDateStr } from '@/lib/utils';

/** R168: the runner's own load and sleep (lib/load-sleep) and GET /api/load-sleep. */

const TODAY = '2026-12-16';
const run = (daysAgo: number, km: number, strava = false): LoadRun => ({ id: `${daysAgo}-${km}`, date: addDaysToDateStr(TODAY, -daysAgo), km, strava });
const load = (runs: LoadRun[]) => buildOwnLoad(runs, TODAY);
/** 42 km in the last seven days, 98 in the three weeks before: a usual of 35. */
const FULL = [run(2, 18), run(4, 12), run(6, 12), run(8, 15), run(12, 20), run(16, 15), run(20, 15), run(23, 15), run(27, 18)];

describe('buildOwnLoad (pure)', () => {
  it('the last seven days against the usual, and the longest run against the thirty days before it', () => {
    expect(load(FULL)).toEqual({
      status: 'ready', daysKnown: 28, daysLeft: 0, stravaOnlyRuns: 0,
      week: { km: 42, usualKm: 35, word: 'bit_more' },
      longest: { km: 18, date: '2026-12-14', beforeKm: 20, word: 'within' },
    });
    const step = FULL.map((r) => (r.km === 20 ? { ...r, km: 15 } : r)).filter((r) => r.id !== '27-18').concat(run(27, 14), run(33, 40));
    expect(load(step).longest).toMatchObject({ km: 18, beforeKm: 15, word: 'clear_step' }); // 33 days ago is 31 before that run
  });

  it('the words', () => {
    expect([7.9, 8, 11, 11.1, 13, 13.1].map((km) => weekWord(km, 10))).toEqual(['less', 'usual', 'usual', 'bit_more', 'bit_more', 'more']);
    expect([10, 11, 11.1].map((km) => longestWord(km, 10))).toEqual(['within', 'bit_more', 'clear_step']);
  });

  it('under four weeks: learning, with the days left and no number', () => {
    expect(load([run(0, 5), run(18, 5)])).toMatchObject({ status: 'learning', daysKnown: 19, daysLeft: 9, week: null, longest: null });
    expect(load([run(0, 5), run(14, 5), run(26, 5)])).toMatchObject({ status: 'learning', daysLeft: 1 });
    expect(load([run(0, 5), run(14, 5), run(27, 5)]).status).toBe('ready');
  });

  it('after a long break it learns again, and does not say "more" against almost nothing', () => {
    expect(load([run(0, 10), run(3, 10), run(30, 10), run(34, 10)])).toMatchObject({ status: 'learning', daysKnown: 4 });
    expect(load([run(22, 10), run(30, 10)])).toMatchObject({ status: 'none', daysKnown: 0, daysLeft: 28 });
  });

  it('no runs, and a week without one', () => {
    expect(load([])).toMatchObject({ status: 'none', week: null, longest: null, stravaOnlyRuns: 0 });
    expect(load([run(10, 10), run(20, 10), run(30, 10)])).toMatchObject({ status: 'ready', week: { km: 0, usualKm: 5, word: 'less' }, longest: null });
  });

  it('runs that came only from Strava are not counted: a few are said, many are "not enough"', () => {
    expect(load([...FULL, run(10, 30, true)])).toMatchObject({ status: 'ready', stravaOnlyRuns: 1, week: { km: 42 }, longest: { km: 18 } });
    expect(load([run(1, 30, true), run(20, 10, true)])).toMatchObject({ status: 'not_enough', stravaOnlyRuns: 2, week: null, longest: null });
    // Three of this week's runs, and a month of others: not "0 km".
    const month = [8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32].map((d) => run(d, 10));
    expect(load([...month, run(1, 9, true), run(3, 9, true), run(5, 9, true)])).toMatchObject({ status: 'not_enough', week: null, stravaOnlyRuns: 3 });
    expect(load([...FULL, run(1, 9, true), run(3, 9, true), run(5, 9, true)])).toMatchObject({ status: 'not_enough', week: null });
  });

  it('what is outside the days, or ahead, does not count', () => {
    expect(load([...FULL, run(-1, 50), run(40, 50)])).toEqual(load(FULL));
  });
});

describe('buildOwnSleep (pure)', () => {
  const nights = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ date: addDaysToDateStr(TODAY, -i - from), seconds: i === 0 ? 24600 : 25800 }));
  it('last night, and the usual from fourteen nights on', () => {
    expect(buildOwnSleep(nights(14), TODAY)).toEqual({ date: TODAY, seconds: 24600, usualSeconds: 25800 });
    expect(buildOwnSleep(nights(13, 1), TODAY)).toEqual({ date: '2026-12-15', seconds: 24600, usualSeconds: null });
  });
  it('no night, an old one, or a zero = no line', () => {
    expect(buildOwnSleep([], TODAY)).toBeNull();
    expect(buildOwnSleep(nights(20, 2), TODAY)).toBeNull();
    expect(buildOwnSleep([{ date: TODAY, seconds: 0 }], TODAY)).toBeNull();
  });
});

describe('buildOwnNights (pure)', () => {
  const night = (daysAgo: number, seconds = 25200) => ({ date: addDaysToDateStr(TODAY, -daysAgo), seconds });
  it('the nights of seven days, oldest first; an empty one is not a night', () => {
    expect(buildOwnNights([night(0), night(3, 0), night(6), night(7), night(2, 21600)], TODAY)).toEqual({ week: [night(6), night(2, 21600), night(0)].map((n) => ({ ...n, bedtime: null, wake: null })), lastDate: TODAY });
  });
  it('carries the bedtime and wake time when the night has them, null when not', () => {
    const n = { ...night(0), bedtime: '23:10', wake: '06:40' };
    expect(buildOwnNights([n, night(1)], TODAY).week).toEqual([{ ...night(1), bedtime: null, wake: null }, n]);
  });
  it('a week with none is not a month with none', () => {
    expect(buildOwnNights([night(9), night(12), night(1, 0)], TODAY)).toEqual({ week: [], lastDate: '2026-12-07' });
    expect(buildOwnNights([night(1, 0), night(2, 0), night(30), night(-1)], TODAY)).toEqual({ week: [], lastDate: null });
    expect(buildOwnNights([], TODAY)).toEqual({ week: [], lastDate: null });
  });
});

describe('GET /api/load-sleep', () => {
  it('only the caller, only with the switch, never under 21, and a failed read is an error', async () => {
    vi.resetModules();
    const state = { flag: true, id: 'me' as string | null, young: new Set<string>(), youngFails: false, viewer: undefined as string | undefined };
    const read = vi.fn(async () => ({ load: { status: 'none' }, sleep: null }));
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: state.id, isStaff: true, isSuperUser: true, viewingAsBy: state.viewer } }) }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'own_load_sleep' && state.flag }));
    vi.doMock('@/lib/academy/u21', () => ({ u21Among: async () => { if (state.youngFails) throw new Error('down'); return state.young; } }));
    vi.doMock('@/lib/sentry/report-route-error', () => ({ reportRouteError: () => {} }));
    vi.doMock('@/lib/load-sleep/server', () => ({ loadOwnLoadSleep: read }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('@/app/api/load-sleep/route');
    const call = (q = '') => GET(new Request(`https://x.test/api/load-sleep${q}`));

    state.flag = false;
    expect((await call()).status).toBe(404);
    state.flag = true;
    state.young = new Set(['me']);
    expect((await call()).status).toBe(404);
    state.youngFails = true;
    expect((await call()).status).toBe(500);
    state.youngFails = false; state.young = new Set();
    // "View as": the id is the viewed person's.
    state.viewer = 'admin@example.test';
    expect((await call()).status).toBe(404);
    state.viewer = undefined;
    expect(read).not.toHaveBeenCalled();

    // The admin too: somebody else's id in the address changes nothing.
    const ok = await call('?athleteId=other');
    expect(await ok.json()).toEqual({ load: { status: 'none' }, sleep: null });
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(read).toHaveBeenCalledWith(expect.anything(), 'me');
    read.mockRejectedValueOnce(new Error('down'));
    expect((await call()).status).toBe(500);
    state.id = null;
    expect((await call()).status).toBe(404);
  });
});

describe('loadOwnLoadSleep', () => {
  it('reads one runner; a run Garmin and Strava both have is counted once; a failed read throws', async () => {
    vi.resetModules();
    vi.doUnmock('@/lib/load-sleep/server');
    const { createMemoryDb } = await import('./helpers/memory-db');
    let fails = '';
    let missing = false;
    const mem = createMemoryDb({
      schema: {
        athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'activity_type', 'source', 'garmin_activity_id'],
        athlete_wellness: ['athlete_id', 'date', 'sleep_seconds'],
      },
      fail: (q) => {
        if (missing && q.table === 'athlete_wellness') return { code: '42P01', message: 'relation "athlete_wellness" does not exist' };
        return q.table === fails ? { code: '57014', message: 'down' } : null;
      },
    });
    const row = (id: string, daysAgo: number, over = {}) => ({ id, athlete_id: 'me', start_time: `${addDaysToDateStr(TODAY, -daysAgo)}T06:00:00Z`, distance: 10000, duration: 3000, activity_type: 'running', source: 'garmin', garmin_activity_id: 1, ...over });
    mem.tables.athlete_activities.push(
      row('1', 1), row('2', 1, { source: 'strava' }), row('3', 2, { athlete_id: 'other', distance: 40000 }), row('4', 3, { activity_type: 'cycling' }),
      row('5', 10, { source: 'manual' }), row('6', 20), row('7', 27), row('8', 28), row('9', 29), row('10', 12, { source: null, garmin_activity_id: -9 }),
    );
    mem.tables.athlete_wellness.push({ athlete_id: 'me', date: TODAY, sleep_seconds: 24600 }, { athlete_id: 'other', date: TODAY, sleep_seconds: 1 });
    const { loadOwnLoadSleep } = await import('@/lib/load-sleep/server');
    const read = () => loadOwnLoadSleep(mem.client as never, 'me', new Date(`${TODAY}T10:00:00Z`));
    expect(await read()).toMatchObject({
      load: { status: 'ready', week: { km: 10, usualKm: 10 }, longest: { km: 10, beforeKm: 10 }, stravaOnlyRuns: 1 },
      sleep: { date: TODAY, seconds: 24600, usualSeconds: null },
      nights: { week: [{ date: TODAY, seconds: 24600, bedtime: null, wake: null }], lastDate: TODAY },
    });
    missing = true;
    expect((await read()).sleep).toBeNull();
    missing = false;
    for (const t of ['athlete_activities', 'athlete_wellness']) { fails = t; await expect(read()).rejects.toBeTruthy(); }
  });
});

import { parseSleepPayload } from '@/lib/garmin/client';
import { clockOf } from '@/lib/load-sleep/server';

describe('bedtime / wake from Garmin', () => {
  it('reads the local timestamps (ms, wall clock as UTC) and leaves null what is missing', () => {
    const r = parseSleepPayload({ dailySleepDTO: { sleepTimeSeconds: 25200, sleepStartTimestampLocal: Date.UTC(2026, 11, 29, 23, 10), sleepEndTimestampLocal: Date.UTC(2026, 11, 30, 6, 40) } });
    expect(r.sleepStartLocal).toBe('2026-12-29T23:10:00');
    expect(clockOf(r.sleepStartLocal)).toBe('23:10');
    expect(clockOf(r.sleepEndLocal)).toBe('06:40');
    const none = parseSleepPayload({ dailySleepDTO: { sleepTimeSeconds: 25200 } });
    expect(none.sleepStartLocal).toBeNull();
    expect(clockOf(null)).toBeNull();
  });
});
