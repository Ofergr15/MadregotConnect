import { describe, expect, it, vi } from 'vitest';
import { buildOwnForm, type FormRow } from '@/lib/load-sleep/form';
import { shiftDate } from '@/lib/academy/load';

/** 156c: the runner's own form (lib/load-sleep/form.ts) and the `form` of GET /api/load-sleep. Invented numbers. */

const TODAY = '2026-12-16';
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const row = (daysAgo: number, load: number | null, source: FormRow['source'] = load == null ? 'none' : 'pace'): FormRow =>
  ({ activityId: `r${daysAgo}`, date: shiftDate(TODAY, -daysAgo), load, source });
/** A run every day from `from` days ago up to yesterday. */
const daily = (from: number, load: number, source: FormRow['source'] = 'pace') => Array.from({ length: from }, (_, i) => row(i + 1, load, source));
const form = (rows: FormRow[], over: Partial<Parameters<typeof buildOwnForm>[0]> = {}) =>
  buildOwnForm({ rows, stravaOnly: new Set(), today: TODAY, feed: null, pending: 0, now: NOW, ...over });
const strava = (...days: number[]) => new Set(days.map((d) => `r${d}`));

describe('buildOwnForm (pure)', () => {
  it('fitness over 42 days, fatigue over 7, form = one less the other, as of yesterday', () => {
    // By hand for the same load every day from zero: F = L(1 − (41/42)^n), A = L(1 − (6/7)^n).
    const F = 50 * (1 - (41 / 42) ** 60), A = 50 * (1 - (6 / 7) ** 60);
    expect(form(daily(60, 50))).toEqual({
      status: 'ready', asOf: '2026-12-15', fitness: Math.round(F), fatigue: Math.round(A), form: Math.round(F - A), band: 'working', basis: 'pace',
    });
  });

  it("today's run changes nothing until tomorrow", () => {
    expect(form([...daily(60, 50), row(0, 200)])).toEqual(form(daily(60, 50)));
  });

  it('a week of rest leaves form above zero, a heavy one below', () => {
    const before = daily(90, 50).filter((r) => r.date < shiftDate(TODAY, -7));
    const rest = form(before), heavy = form([...before, ...[1, 2, 3, 4, 5, 6, 7].map((d) => row(d, 120))]);
    expect(rest).toMatchObject({ status: 'ready', band: 'fresh' });
    expect(heavy).toMatchObject({ status: 'ready', band: 'veryTired' });
    expect(rest.status === 'ready' && rest.form > 0 && heavy.status === 'ready' && heavy.form < 0).toBe(true);
  });

  it('under six weeks there is no number, only the days', () => {
    expect(form(daily(19, 50))).toEqual({ status: 'learning', daysKnown: 19, daysLeft: 23 });
    expect(form(daily(41, 50))).toEqual({ status: 'learning', daysKnown: 41, daysLeft: 1 });
    expect(form(daily(42, 50)).status).toBe('ready');
    expect(form([])).toEqual({ status: 'learning', daysKnown: 0, daysLeft: 42 });
  });

  it('a run with neither a test nor a heart rate is not a zero: a few pass, more than a fifth do not', () => {
    const some = (n: number) => daily(60, 50).map((r, i) => (i < n ? { ...r, load: null, source: 'none' as const } : r));
    expect(form(some(8)).status).toBe('ready');
    expect(form(some(9))).toEqual({ status: 'not_enough', why: 'runs' });
    expect(form(daily(60, 0).map((r) => ({ ...r, load: null, source: 'none' as const })))).toEqual({ status: 'not_enough', why: 'runs' });
  });

  it('nothing for six weeks: an old history that fades gives no number', () => {
    expect(form(daily(120, 50).filter((r) => r.date < shiftDate(TODAY, -50)))).toEqual({ status: 'not_enough', why: 'runs' });
  });

  it('a ride or the second copy of a run is not a run', () => {
    expect(form([...daily(60, 50), ...[1, 2, 3, 4, 5].map((d) => ({ ...row(d, null, 'not_run'), activityId: `x${d}` }))])).toEqual(form(daily(60, 50)));
  });

  it('runs that came only from Strava are never counted; many of them, or many this week = not enough', () => {
    const all = daily(60, 50);
    const one = form(all, { stravaOnly: strava(20) });
    const without = form(all.map((r) => (r.activityId === 'r20' ? { ...r, load: null, source: 'none' as const } : r)));
    expect(one).toEqual(without);
    expect(one.status).toBe('ready');
    expect(form(all, { stravaOnly: strava(1, 3) })).toEqual({ status: 'not_enough', why: 'strava' });
    expect(form(all, { stravaOnly: strava(...Array.from({ length: 9 }, (_, i) => 10 + i)) })).toEqual({ status: 'not_enough', why: 'strava' });
    // Also for somebody new: it is not "wait 23 more days", which would not help.
    expect(form(daily(19, 50), { stravaOnly: new Set(daily(19, 50).map((r) => r.activityId)) })).toEqual({ status: 'not_enough', why: 'strava' });
  });

  it('the one long run of every week, or the months before Garmin, from Strava: few by count, but the number would be wrong', () => {
    const week = daily(60, 50).filter((_, i) => i % 7 < 5);
    const long = new Set(week.filter((_, i) => i % 5 === 0).map((r) => r.activityId));
    const timed = week.map((r) => ({ ...r, sec: long.has(r.activityId) ? 9000 : 2400 }));
    expect(form(timed, { stravaOnly: long })).toEqual({ status: 'not_enough', why: 'strava' });
    // 50 days of Garmin after 100 of Strava: fitness would start from zero. After 80 days what is missing has faded.
    const before = (from: number) => new Set(daily(150, 50).filter((r) => r.date < shiftDate(TODAY, -from)).map((r) => r.activityId));
    expect(form(daily(150, 50), { stravaOnly: before(50) })).toEqual({ status: 'not_enough', why: 'strava' });
    expect(form(daily(150, 50), { stravaOnly: before(80) }).status).toBe('ready');
  });

  it('Garmin that stopped, also while Strava goes on, and runs not worked out yet: no number', () => {
    const garmin = { garmin_auth: true, garmin_last_sync_at: '2026-12-10T10:00:00Z', strava_auth: true, strava_last_sync_at: '2026-12-16T09:00:00Z' };
    expect(form(daily(60, 50), { feed: garmin })).toEqual({ status: 'stopped' });
    expect(form(daily(60, 50), { feed: { ...garmin, garmin_last_sync_at: '2026-12-16T09:00:00Z' } }).status).toBe('ready');
    expect(form(daily(60, 50), { pending: 3 })).toEqual({ status: 'computing' });
  });

  it('says what the numbers stand on', () => {
    expect(form(daily(60, 50, 'hr'))).toMatchObject({ basis: 'heart_rate' });
    expect(form([...daily(60, 50).slice(5), ...daily(5, 50, 'hr')])).toMatchObject({ basis: 'mixed' });
    expect(form(daily(60, 50).map((r) => (r.date < shiftDate(TODAY, -42) ? { ...r, source: 'hr' as const } : r)))).toMatchObject({ basis: 'pace' });
  });
});

describe('loadOwnForm', () => {
  async function setup() {
    vi.resetModules();
    const { createMemoryDb } = await import('./helpers/memory-db');
    let fails = '';
    const mem = createMemoryDb({
      schema: {
        athletes: ['id', 'is_academy', 'has_garmin', 'has_strava', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at', 'garmin_auth', 'strava_auth'],
        athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'activity_type', 'source', 'garmin_activity_id', 'strava_activity_id'],
        athlete_wellness: ['athlete_id', 'date', 'resting_hr'],
        academy_tests: ['athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status', 'activity_id'],
      },
      fail: (q) => (q.table === fails ? { code: '42501', message: 'down' } : null),
    });
    mem.tables.athletes.push({ id: 'me', is_academy: true }, { id: 'club', is_academy: false });
    // An hour a day at 5:00, heart rate 150, from both of them; the resting pulse of `me` is 50.
    for (const id of ['me', 'club']) for (let d = 1; d <= 50; d += 1) {
      mem.tables.athlete_activities.push({
        id: `${id}-${d}`, athlete_id: id, start_time: `${shiftDate(TODAY, -d)}T06:00:00Z`, distance: 12000, duration: 3600, moving_duration: 3600,
        average_hr: 150, max_hr: 190, laps: null, splits: null, activity_type: 'running', source: 'garmin', garmin_activity_id: d, strava_activity_id: null,
      });
    }
    for (let d = 0; d < 10; d += 1) mem.tables.athlete_wellness.push({ athlete_id: 'me', date: shiftDate(TODAY, -d), resting_hr: 50 });
    const { loadOwnForm } = await import('@/lib/load-sleep/form-server');
    return { mem, read: (id = 'me') => loadOwnForm(mem.client as never, id, new Date(NOW)), fail: (t: string) => { fails = t; } };
  }

  it('an academy runner, by heart rate when there is no test; nobody else', async () => {
    const { mem, read } = await setup();
    // (150 − 50) ÷ (0.89 × 190 − 50) = 0.8395, squared, for one hour: 70.
    const F = 70 * (1 - (41 / 42) ** 50), A = 70 * (1 - (6 / 7) ** 50);
    expect(await read()).toMatchObject({ status: 'ready', basis: 'heart_rate', fitness: Math.round(F), fatigue: Math.round(A) });
    expect(await read('club')).toBeNull();
    // No test and no resting pulse: nothing to go by.
    mem.tables.athlete_wellness.length = 0;
    expect(await read()).toEqual({ status: 'not_enough', why: 'runs' });
  });

  it('rows whose only source is Strava are found by the source, and by the id of before it', async () => {
    const { mem, read } = await setup();
    for (const r of mem.tables.athlete_activities.filter((a) => a.athlete_id === 'me').slice(0, 2)) { r.source = null; r.garmin_activity_id = -5; }
    expect(await read()).toEqual({ status: 'not_enough', why: 'strava' });
  });

  it('Garmin only gives a number, Strava only gives none', async () => {
    const { mem, read } = await setup();
    expect((await read())?.status).toBe('ready');
    for (const r of mem.tables.athlete_activities) Object.assign(r, { source: 'strava', garmin_activity_id: -Number(r.garmin_activity_id), strava_activity_id: r.garmin_activity_id });
    expect(await read()).toEqual({ status: 'not_enough', why: 'strava' });
  });

  it('the same run from both, as two rows: counted once, from Garmin', async () => {
    const { mem, read } = await setup();
    const garmin = await read();
    for (const r of mem.tables.athlete_activities.filter((a) => a.athlete_id === 'me')) {
      mem.tables.athlete_activities.push({ ...r, id: `${r.id}-s`, source: 'strava', garmin_activity_id: -Number(r.garmin_activity_id), strava_activity_id: r.garmin_activity_id, max_hr: 215, average_hr: 170 });
    }
    expect(await read()).toEqual(garmin);
  });

  it('both, one run only in Strava: a few change no other load, and its highest heart rate is not used', async () => {
    const { mem, read } = await setup();
    const run = mem.tables.athlete_activities.find((a) => a.id === 'me-20')!;
    Object.assign(run, { average_hr: null, max_hr: null });
    const without = await read();
    Object.assign(run, { source: 'strava', garmin_activity_id: -20, strava_activity_id: 20, average_hr: 180, max_hr: 215 });
    expect(without?.status).toBe('ready');
    expect(await read()).toEqual(without);
  });

  it('a run that Garmin took over from Strava: Garmin\'s distance and laps count, a heart rate or laps of Strava do not', async () => {
    const { mem, read } = await setup();
    const mine = mem.tables.athlete_activities.filter((a) => a.athlete_id === 'me');
    for (const r of mine) r.strava_activity_id = 900 + Number(r.garmin_activity_id);
    // By heart rate only, and nobody knows whose it is.
    expect(await read()).toEqual({ status: 'not_enough', why: 'strava' });
    mem.tables.academy_tests.push({ athlete_id: 'me', test_date: shiftDate(TODAY, -60), protocol: '30min', duration_sec: 1800, distance_m: 6000, excluded_reason: null, status: 'approved', activity_id: null });
    const byPace = await read();
    expect(byPace).toMatchObject({ status: 'ready', basis: 'pace' });
    for (const r of mine) r.laps = [1, 2].map((n) => ({ lap_index: n, distance: 6000, moving_time: 1200, elapsed_time: 1200, average_heartrate: 180 }));
    expect(await read()).toEqual(byPace);
    for (const r of mine) r.laps = [1, 2].map((n) => ({ lapIndex: n, distance: 6000, duration: 1200, averagePace: 200, averageHR: 180, maxHR: 185 }));
    expect(await read()).not.toEqual(byPace);
  });

  it('a test taken from a Strava run prices nothing, and an older test does not take its place', async () => {
    const { mem, read } = await setup();
    mem.tables.athlete_wellness.length = 0;
    const test = (ago: number, activity_id: string | null) => ({ athlete_id: 'me', test_date: shiftDate(TODAY, -ago), protocol: '30min', duration_sec: 1800, distance_m: 6000, excluded_reason: null, status: 'approved', activity_id });
    const old = { ...mem.tables.athlete_activities[0], id: 'old', start_time: `${shiftDate(TODAY, -500)}T06:00:00Z`, garmin_activity_id: 500 };
    mem.tables.athlete_activities.push(old);
    mem.tables.academy_tests.push(test(60, 'old'));
    expect(await read()).toMatchObject({ status: 'ready', basis: 'pace' });
    Object.assign(old, { source: 'strava', garmin_activity_id: -500, strava_activity_id: 500 });
    expect(await read()).toEqual({ status: 'not_enough', why: 'strava' });
    mem.tables.academy_tests.push(test(90, null));
    expect(await read()).toEqual({ status: 'not_enough', why: 'strava' });
  });

  it("another person's runs, tests and nights change nothing, and nothing is stored", async () => {
    const { mem, read } = await setup();
    const mine = await read();
    for (const r of mem.tables.athlete_activities.filter((a) => a.athlete_id === 'club')) Object.assign(r, { source: 'strava', strava_activity_id: 7, max_hr: 220, duration: 9000 });
    mem.tables.academy_tests.push({ athlete_id: 'club', test_date: shiftDate(TODAY, -60), protocol: '30min', duration_sec: 1800, distance_m: 9000, excluded_reason: null, status: 'approved', activity_id: null });
    mem.tables.athlete_wellness.push({ athlete_id: 'club', date: TODAY, resting_hr: 80 });
    expect(await read()).toEqual(mine);
    expect(mem.tables.activity_loads ?? []).toEqual([]);
  });

  it('a read that failed is "unread", never a number', async () => {
    const { read, fail } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const t of ['athletes', 'athlete_activities', 'academy_tests', 'athlete_wellness']) { fail(t); expect(await read()).toEqual({ status: 'unread' }); }
  });
});

describe('GET /api/load-sleep, form', () => {
  it('only with its own switch, only the caller, and not a key at all otherwise', async () => {
    vi.resetModules();
    const on = new Set(['own_load_sleep']);
    let viewer: string | undefined;
    const read = vi.fn(async () => ({ status: 'computing' }) as unknown);
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: true, viewingAsBy: viewer } }) }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string, id: string) => id === 'me' && on.has(k) }));
    vi.doMock('@/lib/academy/u21', () => ({ u21Among: async () => new Set() }));
    vi.doMock('@/lib/sentry/report-route-error', () => ({ reportRouteError: () => {} }));
    vi.doMock('@/lib/load-sleep/server', () => ({ loadOwnLoadSleep: async () => ({ load: { status: 'none' }, sleep: null }) }));
    vi.doMock('@/lib/load-sleep/form-server', () => ({ loadOwnForm: read }));
    const { GET } = await import('@/app/api/load-sleep/route');
    const call = () => GET(new Request('https://x.test/api/load-sleep?athleteId=other'));

    expect(await (await call()).json()).toEqual({ load: { status: 'none' }, sleep: null });
    expect(read).not.toHaveBeenCalled();
    on.add('native_own_load_form');
    expect(await (await call()).json()).toEqual({ load: { status: 'none' }, sleep: null, form: { status: 'computing' } });
    expect(read).toHaveBeenCalledWith(expect.anything(), 'me');
    read.mockResolvedValueOnce(null);
    expect('form' in (await (await call()).json())).toBe(false);
    read.mockClear();
    viewer = 'admin@example.test';
    expect((await call()).status).toBe(404);
    viewer = undefined;
    on.delete('own_load_sleep');
    expect((await call()).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });
});
