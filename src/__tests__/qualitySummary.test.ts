import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clubWeeksDb } from './helpers/club-weeks';
import { clearYouthCache } from '@/lib/youth/world';
import { isPushCategoryMuted, KIND_CATEGORY } from '@/lib/notifications/prefs';

/** Items 159-161: the summary of a marked day, its page's route and its 08:00 push. A memory database and a recorder in place of the push: nothing is sent. Synthetic people only. */
let db: ReturnType<typeof clubWeeksDb>;
type Sent = { athleteId: string; url: string; tag: string; category: string; copy: (l: string) => { title: string; body: string } };
type Result = { status: string; value?: object; reason?: unknown };
const OK: Result = { status: 'fulfilled', value: { subscriptions: 1, delivered: 1 } };
/** `answers`: what one send comes back with, by person; none = it arrived. */
const h = vi.hoisted(() => ({ sent: [] as unknown[], caller: null as unknown, answers: null as null | ((id: string) => unknown) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/push', () => ({ notifyAthletes: async (list: Array<{ athleteId: string }>) => { h.sent.push(...list); return list.map((o) => h.answers?.(o.athleteId) ?? OK); } }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
const { runQualityMorningSummary, SUMMARY_TO_KEY, summaryKey } = await import('@/lib/quality-session/morning-summary');
const { plannedFast } = await import('@/lib/quality-session/team-summary');
const { GET } = await import('@/app/api/quality-summary/route');

const WEEK = '2026-12-27', TUE = '2026-12-29', WED = '2026-12-30';
const at = (day: string, time: string) => new Date(`${day}T${time}:00+02:00`);
/** The morning after Tuesday, unless said. */
const go = (time = '08:00', day = WED) => { vi.setSystemTime(at(day, time)); return runQualityMorningSummary(db.client as never, at(day, time)); };
const page = async (query = `date=${TUE}`) => { const res = await GET(new Request(`https://x.test/api/quality-summary?${query}`)); return { status: res.status, body: await res.json() }; };
const group = async (key: string, query?: string) => (await page(query)).body.day.groups.find((g: { key: string }) => g.key === key);
const sent = () => h.sent as Sent[];
const body = () => sent()[0]?.copy('he').body;
const EASY = (order: number, type: string) => ({ order, type, durationType: 'distance', durationValue: 3000, targetType: 'no_target' });
const SET = [EASY(1, 'warmup'), { order: 2, type: 'interval', durationType: 'distance', durationValue: 4000, targetType: 'pace', targetPaceMinPerKm: 235, targetPaceMaxPerKm: 245 }, EASY(3, 'cooldown')];
const workout = (dayOfWeek: number, important?: boolean, over: Record<string, unknown> = {}) => ({ dayOfWeek, name: 'Set', partIndex: 1, expectedDistanceM: 10000, steps: SET, ...(important === undefined ? {} : { important }), ...over });
const plan = (...w: unknown[]) => ({ group1: { workouts: w }, group2: { workouts: w }, group3: { workouts: w } });

let n = 0;
const person = (id: string, over: Record<string, unknown> = {}) => db.tables.athletes.push({
  id, name: `Name ${id}`, status: 'active', approved: true, email: `${id}@example.test`, role: 'runner', extra_roles: [], is_super_user: false,
  is_academy: false, academy_track: null, academy_band_id: null, group_id: 'g1', is_youth: false, created_at: '2026-01-01', garmin_auth: 'set', strava_auth: null,
  garmin_last_sync_at: '2026-12-29T20:00:00Z', strava_last_sync_at: null, ...over,
});
/** A run of the marked workout; `of`: of that day's workout; `free`: matched to none; `answer`: effort, and whether there was pain. */
const ran = (who: string, o: { free?: boolean; km?: number; day?: string; of?: number; strava?: number; answer?: [number | null, boolean?]; fast?: number; planId?: string } = {}) => {
  const id = `r${++n}`, day = o.day ?? TUE, km = o.km ?? 10;
  db.tables.athlete_activities.push({
    id, garmin_activity_id: n, strava_activity_id: o.strava ?? null, athlete_id: who, start_time: `${day}T05:${String(n).padStart(2, '0')}:00`, distance: km * 1000, duration: 3000 + n * 40, average_pace: 300, average_hr: null, activity_type: 'running',
    laps: o.fast ? [{ distance: 3000, duration: 990 }, { distance: 4000, duration: o.fast * 4 }, { distance: 3000, duration: 990 }] : null,
  });
  if (!o.free) db.tables.activity_plan_matches.push({ activity_id: id, weekly_plan_id: o.planId ?? 'p1', workout_key: `day-${o.of ?? (day === WED ? 3 : 2)}-part-1-single`, group_number: 1, athlete_id: who });
  if (o.answer) db.tables.workout_feedback.push({ athlete_id: who, garmin_activity_id: o.strava ? -o.strava : n, difficulty: o.answer[0], pain: o.answer[1] ?? false, withdrawn_at: null });
};
const on = (feature: string, scope = '*') => db.tables.feature_enablements.push({ feature, scope_type: scope === '*' ? 'club' : 'athlete', scope_id: scope, enabled: true, set_by: null, set_at: null });

beforeEach(() => {
  n = 0; h.sent.length = 0; h.answers = null; clearYouthCache();
  h.caller = { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(WED, '10:00'));
  db = clubWeeksDb({
    athletes: ['id', 'name', 'status', 'approved', 'email', 'role', 'extra_roles', 'is_super_user', 'is_academy', 'academy_track', 'academy_intake', 'academy_band_id', 'group_id', 'is_youth', 'created_at', 'garmin_auth', 'strava_auth', 'garmin_last_sync_at', 'strava_last_sync_at',
      'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
    groups: ['id', 'name'], academy_bands: ['id', 'name', 'band_number', 'sort_order'], workout_attendance: ['athlete_id', 'group_label', 'week_start_date', 'day_of_week', 'attending'],
    athlete_activities: ['id', 'garmin_activity_id', 'strava_activity_id', 'athlete_id', 'start_time', 'distance', 'duration', 'average_pace', 'average_hr', 'activity_type', 'laps', 'source'],
    workout_deliveries: ['id', 'athlete_id', 'plan_id', 'workout_date', 'workout_key', 'status', 'garmin_workout_id', 'provider', 'superseded_at', 'created_at'],
    activity_plan_matches: ['activity_id', 'weekly_plan_id', 'workout_key', 'group_number', 'athlete_id'],
    athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'], athlete_devices: ['athlete_id', 'health_authorized', 'scheduler_authorized', 'revoked_at'],
    pain_reports: ['id', 'athlete_id', 'withdrawn_at', 'created_at'], workout_feedback: ['athlete_id', 'garmin_activity_id', 'difficulty', 'pain', 'withdrawn_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  }, { unique: { app_settings: [['key']] }, maxRows: 1000 });
  on('quality_morning_summary'); on('quality_summary_page');
  db.tables.groups.push({ id: 'g1', name: 'דבוקה 1' }, { id: 'g2', name: 'דבוקה 2' });
  db.tables.academy_bands.push({ id: 'b1', name: 'רמה 1', band_number: 4, sort_order: 1 });
  person('coach', { role: 'coach', group_id: null }); person('boss', { role: 'admin', group_id: null, is_super_user: true });
  for (const id of ['a', 'b', 'c', 'd', 'e']) person(id);
  person('x', { group_id: 'g2' }); person('y', { group_id: 'g2' });
  db.week(WEEK, 'pushed', plan(workout(2, true), workout(3)));
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});

describe('the numbers of a group', () => {
  it('ran, no data and missed add up to planned; effort, pain and plan against actual', async () => {
    ran('a', { answer: [6], fast: 240 }); ran('b', { answer: [7, true], fast: 238 }); ran('c', { answer: [8], fast: 242, km: 9 }); ran('d', { answer: [6], fast: 250, km: 9 });
    db.tables.athletes.find((p) => p.id === 'e')!.garmin_auth = null;
    expect(await group('pack-1')).toEqual({
      key: 'pack-1', name: 'דבוקה 1', kind: 'pack', workout: 'Set', planned: 5, ran: 4, noData: 1, missed: 0,
      answers: { answered: 4, effort: 7, pain: 1 }, vsPlan: { distance: { planned: 10, actual: 9.5 }, fastPace: { planned: 240, actual: 243 } },
    });
  });
  it('no sync since the group finished = no data; synced later and no run = missed; an iPhone alone is never "missed"', async () => {
    ran('a');
    const set = (id: string, over: object) => Object.assign(db.tables.athletes.find((p) => p.id === id)!, over);
    set('b', { garmin_last_sync_at: '2026-12-29T02:00:00Z' }); set('c', { garmin_last_sync_at: null });
    set('d', { garmin_auth: null }); db.tables.athlete_devices.push({ athlete_id: 'd', health_authorized: true, scheduler_authorized: false, revoked_at: null });
    expect(await group('pack-1')).toMatchObject({ planned: 5, ran: 1, noData: 3, missed: 1 });
  });
  it('injured, or on a break that day: not planned, never "missed"; one that is over or ahead changes nothing, and whoever ran is in it', async () => {
    person('f'); person('g');
    const set = (id: string, over: object) => Object.assign(db.tables.athletes.find((p) => p.id === id)!, over);
    const off = (from: string, until: string) => ({ availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from, until }) });
    set('a', off('2026-12-28', TUE)); set('b', off('2026-12-20', '2026-12-28')); set('c', off(WED, WED));
    set('d', { availability: 'injured', availability_since: '2026-12-20T08:00:00Z' }); set('e', { availability: 'injured', availability_since: `${WED}T05:00:00Z` });
    set('f', off('2026-12-28', TUE)); ran('f');
    const g = await group('pack-1');
    expect(g).toMatchObject({ planned: 5, ran: 1 }); // b, c, e, f, g
    expect(g.noData + g.missed).toBe(4);
  });
  it('a run that is not the workout is no "ran", and nothing of it counts. The same run twice counts once, a stub not at all', async () => {
    for (const id of ['a', 'b', 'c', 'd']) ran(id, { of: 3, answer: [9] });
    ran('e', { free: true, km: 0.4 });
    db.tables.athletes.find((p) => p.id === 'd')!.garmin_last_sync_at = null;
    expect(await group('pack-1')).toMatchObject({ planned: 5, ran: 0, noData: 1, missed: 4, answers: { withheld: 'few_answers' }, vsPlan: { distance: { withheld: 'few_runs' } } });
  });
  it('two of a pack who started in one minute and ran the same metre are two; the same second as well is one run on two accounts', async () => {
    ran('a'); ran('b'); ran('c');
    const [a, b, c] = db.tables.athlete_activities;
    Object.assign(b, { start_time: a.start_time }); Object.assign(c, { start_time: a.start_time, duration: a.duration });
    expect(await group('pack-1')).toMatchObject({ planned: 5, ran: 2 });
  });
  describe('a run that arrived twice, from the watch and from Strava', () => {
    /** a's run once more, a minute later and 80 m longer; `match`: which recording the matcher tied. */
    const twice = (match: 'watch' | 'strava' | 'both', answer?: [number]) => {
      for (const id of ['a', 'b', 'c', 'd']) ran(id, { free: id === 'a' && match === 'strava', answer: id === 'a' ? undefined : [6] });
      const [first] = db.tables.athlete_activities; first.source = 'garmin';
      ran('a', { km: 10.08, free: match === 'watch', answer });
      Object.assign(db.tables.athlete_activities.at(-1)!, { source: 'strava', start_time: `${TUE}T05:02:00`, duration: 3041 });
    };
    it.each(['watch', 'strava', 'both'] as const)('its km count once, by the recording that is kept (matched: %s)', async (match) => {
      twice(match);
      expect(await group('pack-1')).toMatchObject({ planned: 5, ran: 4, noData: 0, missed: 1, vsPlan: { distance: { planned: 10, actual: 10 } } });
    });
    it('an answer on the other recording is the run\'s', async () => {
      twice('watch', [10]);
      expect((await group('pack-1')).answers).toEqual({ answered: 4, effort: 7, pain: 0 });
    });
    it('two real runs of the workout, morning and evening, are two', async () => {
      for (const id of ['a', 'b', 'c', 'd']) ran(id);
      ran('a'); Object.assign(db.tables.athlete_activities.at(-1)!, { source: 'strava', start_time: `${TUE}T18:00:00` });
      expect((await group('pack-1')).vsPlan.distance).toEqual({ planned: 10, actual: 12.5 });
    });
  });
  it('a run that day with no match at all is not known, not "missed": the matcher may have failed', async () => {
    ran('a'); ran('b', { free: true }); ran('c', { of: 3 }); ran('d', { free: true, day: WED });
    expect(await group('pack-1')).toMatchObject({ planned: 5, ran: 1, noData: 1, missed: 3 });
    ran('b', { of: 3 }); // another run of theirs was matched, so the matcher did work
    expect(await group('pack-1')).toMatchObject({ ran: 1, noData: 0, missed: 4 });
  });
  it('a plan that does not say it is null, not 0', async () => {
    db.tables.weekly_plans[0].parsed_workouts = plan(workout(2, true, { expectedDistanceM: undefined, steps: [] }));
    for (const id of ['a', 'b', 'c', 'd']) ran(id);
    const { distance, fastPace } = (await group('pack-1')).vsPlan;
    expect(fastPace).toBeNull(); expect(distance === null || 'withheld' in distance || distance.planned > 0).toBe(true);
  });
  it('a week stored as one list: each pack against its own pace', async () => {
    person('z', { group_id: 'g2' }); person('w', { group_id: 'g2' });
    const [warm, rep, cool] = SET as Array<Record<string, unknown>>;
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [workout(2, true, { steps: [warm, { ...rep, group2Pace: { min: 255, max: 265 } }, cool] })] };
    for (const id of ['a', 'b', 'c', 'd', 'x', 'y', 'z', 'w']) ran(id, { fast: 250 });
    expect([(await group('pack-1')).vsPlan.fastPace, (await group('pack-2')).vsPlan.fastPace]).toEqual([{ planned: 240, actual: 250 }, { planned: 260, actual: 250 }]);
  });
  it('the planned fast pace: work only, by length; unknown when a rep has no pace', () => {
    const rep = (km: number, pace?: number) => ({ order: 1, type: 'interval', durationType: 'distance', durationValue: km * 1000, targetType: 'pace', targetPaceMinPerKm: pace });
    const easy = { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'pace', targetPaceMinPerKm: 400 };
    expect(plannedFast([{ order: 1, type: 'repeat', repeatCount: 3, repeatSteps: [rep(1, 240), easy] }, rep(1, 200)] as never)).toBe(230);
    expect(plannedFast([rep(1, 240), rep(1)] as never)).toBeNull();
    expect(plannedFast([easy] as never)).toBeNull();
  });
  it('an academy trainee is planned by their own week, in their level; no mark in it = not planned', async () => {
    for (const id of ['t1', 't2', 't3', 't4', 't5']) {
      person(id, { is_academy: true, academy_band_id: 'b1', group_id: id === 't1' ? 'g1' : null });
      db.week(WEEK, 'pushed', { workouts: [workout(2, id !== 't5')] }, { athlete_id: id });
    }
    ran('t1', { planId: 'p2' });
    expect(await group('level-4')).toMatchObject({ name: 'רמה 1', kind: 'academy', planned: 4, ran: 1 });
    expect(await group('pack-1')).toMatchObject({ planned: 5, ran: 0 });
  });
  it('an online trainee is not counted, by any week; with no track set they are in their level', async () => {
    for (const id of ['o1', 'o2', 'o3', 'o4', 'o5']) {
      person(id, { is_academy: true, academy_track: id === 'o5' ? 'online' : null, academy_band_id: 'b1', group_id: null });
      db.week(WEEK, 'pushed', { workouts: [workout(2, true)] }, { athlete_id: id });
    }
    person('o6', { is_academy: true, academy_track: 'online' });
    expect(await group('level-4')).toMatchObject({ planned: 4 });
    expect(await group('pack-1')).toMatchObject({ planned: 5 });
  });
  it('academy_track_from_form: whoever asked for online and is not marked is not counted either; the staff\'s choice wins', async () => {
    const [online, packs] = [{ focus: 'רק תכנית אימון און ליין ומעקב' }, { focus: 'שילוב עם מפגשים פיזיים' }];
    const who = { o1: [null, online], o2: [null, packs], o3: [null, null], o4: ['frontal', online], o5: [null, packs], o6: ['online', packs] } as const;
    for (const [id, [academy_track, academy_intake]] of Object.entries(who)) {
      person(id, { is_academy: true, academy_track, academy_intake, academy_band_id: 'b1', group_id: null });
      db.week(WEEK, 'pushed', { workouts: [workout(2, true)] }, { athlete_id: id });
    }
    expect(await group('level-4')).toMatchObject({ planned: 5 });
    on('academy_track_from_form');
    expect(await group('level-4')).toMatchObject({ planned: 4 });
    expect(await group('pack-1')).toMatchObject({ planned: 5 });
  });
  it('not counted: under-21 without a week of their own, not approved, a fixture, no pack, joined later; the pack said for the day decides', async () => {
    person('youth', { is_youth: true }); person('new', { approved: false });
    person('qa', { email: 'qa@madregot.local' }); person('none', { group_id: null }); person('late', { created_at: '2026-12-30T08:00:00Z' });
    for (const id of ['youth', 'new', 'qa', 'none', 'late']) ran(id);
    db.tables.workout_attendance.push({ athlete_id: 'x', group_label: 'דבוקה 1', week_start_date: WEEK, day_of_week: 2, attending: true });
    expect(await group('pack-1')).toMatchObject({ planned: 6, ran: 0 });
  });
});

describe('a session a coach moved for one runner', () => {
  const KEY = 'day-2-part-1-single';
  const moved = (who: string, to: string, over: Record<string, unknown> = {}) => db.tables.workout_deliveries.push({
    id: `d${db.tables.workout_deliveries.length}`, athlete_id: who, plan_id: 'p1', workout_date: to, workout_key: KEY, status: 'success', garmin_workout_id: '7', provider: 'garmin', superseded_at: null, created_at: '2026-12-28T08:00:00Z', ...over,
  });
  const planned = async () => { const { weekMarked, day } = (await page()).body; return [day.groups[0].planned, weekMarked]; };
  it('is not planned on the day it left; on a day that is marked too it is planned, and run, there', async () => {
    db.tables.weekly_plans[0].parsed_workouts = plan(workout(2, true), workout(3, true));
    moved('a', '2026-12-31');
    expect(await planned()).toEqual([4, [TUE, WED]]);
    db.tables.workout_deliveries.length = 0;
    moved('x', WED); moved('a', WED);
    ran('a', { day: WED, of: 2 }); ran('b', { day: WED });
    expect(await group('pack-1', `date=${WED}`)).toMatchObject({ planned: 5, ran: 2 });
    expect((await group('pack-1')).planned).toBe(4);
  });
  it('four of them on a day with no mark make it a marked day; three do not', async () => {
    for (const id of ['a', 'b', 'c']) moved(id, WED);
    expect((await page()).body.weekMarked).toEqual([TUE]);
    moved('d', WED);
    for (const id of ['a', 'b', 'c', 'd']) ran(id, { day: WED, of: 2 });
    expect((await page(`date=${WED}`)).body).toMatchObject({ weekMarked: [TUE, WED], day: { state: 'marked', total: { planned: 4, ran: 4 } } });
  });
  it('run on the day it was moved to, and matched to something else or to nothing: not known. No run that day: missed', async () => {
    db.tables.weekly_plans[0].parsed_workouts = plan(workout(2, true), workout(5, true));
    const FRI = '2027-01-01';
    vi.setSystemTime(at('2027-01-02', '10:00'));
    for (const p of db.tables.athletes) p.garmin_last_sync_at = '2027-01-01T20:00:00Z';
    for (const id of ['a', 'b', 'c']) moved(id, FRI);
    ran('a', { day: FRI, of: 5 }); ran('b', { day: FRI, of: 3 }); ran('d', { day: FRI, of: 3 }); ran('e', { day: FRI, of: 5 });
    // a's own Friday workout is marked too, so a did run one; d was not moved and ran something else.
    expect(await group('pack-1', `date=${FRI}`)).toMatchObject({ planned: 5, ran: 2, noData: 1, missed: 2 });
  });
  it('only who can be in a group makes a day a marked one: not under-21, online or not approved', async () => {
    person('youth', { is_youth: true }); person('new', { approved: false }); person('online', { is_academy: true, academy_track: 'online' });
    for (const id of ['a', 'b', 'c', 'youth', 'new', 'online']) moved(id, WED);
    expect((await page()).body.weekMarked).toEqual([TUE]);
    moved('d', WED);
    expect((await page()).body.weekMarked).toEqual([TUE, WED]);
  });
  it('the newest place that stands decides, the watch\'s before the iPhone\'s; not one that failed, was replaced, or is of another plan', async () => {
    moved('a', WED); moved('a', TUE, { created_at: '2026-12-28T09:00:00Z' });
    moved('b', WED, { status: 'failed' }); moved('c', WED, { plan_id: 'other' });
    moved('d', WED, { provider: 'apple', garmin_workout_id: null, superseded_at: '2026-12-28T09:00:00Z' });
    expect((await planned())[0]).toBe(5);
    moved('e', WED, { provider: 'apple', garmin_workout_id: null, status: 'pending' });
    expect((await planned())[0]).toBe(4);
  });
  it('by the week they have: their own, not the club\'s they had before', async () => {
    db.week(WEEK, 'pushed', { workouts: [workout(2, true)] }, { athlete_id: 'a' });
    moved('a', WED);
    expect((await planned())[0]).toBe(5);
    moved('a', WED, { plan_id: 'p2' });
    expect((await planned())[0]).toBe(4);
  });
});

describe('what is withheld', () => {
  it('a group of fewer than four: a reason and nothing else, and it is not in the total', async () => {
    ran('a'); ran('x', { answer: [10, true] });
    const { day } = (await page()).body;
    expect(day.groups.map((g: { key: string }) => g.key)).toEqual(['pack-1', 'pack-2', 'pack-3']);
    expect(day.groups[1]).toEqual({ key: 'pack-2', name: 'דבוקה 2', kind: 'pack', withheld: 'few_people' });
    expect(day.total).toEqual({ planned: 5, ran: 1, noData: 0, missed: 4, answers: { withheld: 'few_answers' } });
  });
  it('three answers: withheld without their number, in the group and in the total of the others', async () => {
    person('z', { group_id: 'g2' }); person('w', { group_id: 'g2' });
    for (const id of ['a', 'b', 'c', 'd']) ran(id, { answer: [6] });
    for (const id of ['x', 'y', 'z']) ran(id, { answer: [10, true] });
    const { day } = (await page()).body;
    expect(day.groups[1].answers).toEqual({ withheld: 'few_answers' });
    expect(day.total).toMatchObject({ planned: 9, ran: 7, answers: { answered: 4, effort: 6, pain: 0 } });
  });
  const four = (effort = 7) => { for (const id of ['a', 'b', 'c', 'd']) ran(id, { answer: [effort] }); };
  const answers = async () => (await group('pack-1')).answers;
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap((e) => [[e, false], [e, true]] as Array<[number, boolean]>))('one more answer after the count (effort %i, pain %s) changes nothing', async (effort, hurt) => {
    four();
    const before = await answers();
    ran('e', { answer: [effort, hurt] });
    expect(await answers()).toEqual(before);
    expect(before).toEqual({ answered: 4, effort: 7, pain: 0 });
  });
  it('nor does one who leaves, or takes the answer back', async () => {
    person('f'); four(); ran('e', { answer: [2, true] });
    const before = await page();
    db.tables.athletes.find((p) => p.id === 'e')!.status = 'inactive';
    Object.assign(db.tables.workout_feedback[0], { withdrawn_at: '2026-12-30T08:30:00Z' });
    expect((await page()).body.day.total.answers).toEqual(before.body.day.total.answers);
    expect(await answers()).toEqual({ answered: 5, effort: 6, pain: 1 });
  });
  it('counted again when four more answered; what is kept is numbers of groups that are shown', async () => {
    for (const id of ['f', 'g', 'h', 'i']) person(id);
    four(); ran('x', { answer: [10, true] });
    await page();
    for (const id of ['f', 'g', 'h']) ran(id, { answer: [9, true] });
    expect(await answers()).toMatchObject({ answered: 4, pain: 0 });
    ran('i', { answer: [9, true] });
    expect(await answers()).toEqual({ answered: 8, effort: 8, pain: 4 });
    expect(db.tables.app_settings.map((r) => [r.key, JSON.parse(r.value as string)])).toEqual([[`quality_summary_answers:${TUE}`, { 'pack-1': { answered: 8, effort: 8, pain: 4 }, 'pack-1/distance': { runs: 8, planned: 10, actual: 10 } }]]);
  });
  it('distance and pace are kept the same way: one more run changes nothing, four more do; a day kept with answers alone gets them', async () => {
    for (const id of ['f', 'g', 'h']) person(id);
    db.tables.app_settings.push({ key: `quality_summary_answers:${TUE}`, value: '{"pack-1":{"answered":4,"effort":7,"pain":0}}' });
    const vsPlan = async () => (await group('pack-1')).vsPlan;
    for (const id of ['a', 'b', 'c']) ran(id, { fast: 240 });
    expect(await vsPlan()).toEqual({ distance: { withheld: 'few_runs' }, fastPace: { withheld: 'few_runs' } });
    ran('d', { fast: 240 });
    const first = { distance: { planned: 10, actual: 10 }, fastPace: { planned: 240, actual: 240 } };
    expect(await vsPlan()).toEqual(first);
    ran('e', { fast: 200, km: 20 });
    expect(await group('pack-1')).toMatchObject({ ran: 5, vsPlan: first, answers: { answered: 4, effort: 7 } });
    for (const id of ['f', 'g', 'h']) ran(id, { fast: 240, km: 10 });
    expect(await vsPlan()).toEqual({ distance: { planned: 10, actual: 11.3 }, fastPace: { planned: 240, actual: 235 } });
  });
  it('an answer under the number a run had before it became the watch\'s is counted', async () => {
    for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) ran(id, { answer: [6], strava: 700 + i });
    expect(await answers()).toMatchObject({ answered: 4, effort: 6 });
  });
  it('before 08:00 the next morning there are no answers yet, whatever came; two readers together see the same', async () => {
    four();
    for (const [day, time] of [[TUE, '12:00'], [WED, '07:59']]) {
      vi.setSystemTime(at(day, time));
      expect((await page()).body.day).toMatchObject({ total: { ran: 4, answers: { withheld: 'not_yet' } } });
      expect(await answers()).toEqual({ withheld: 'not_yet' });
      expect((await group('pack-1')).vsPlan).toEqual({ distance: { withheld: 'not_yet' }, fastPace: { withheld: 'not_yet' } });
    }
    expect(db.tables.app_settings).toEqual([]);
    vi.setSystemTime(at(WED, '08:00'));
    const [one, two] = await Promise.all([answers(), answers()]);
    expect(one).toEqual({ answered: 4, effort: 7, pain: 0 }); expect(two).toEqual(one);
  });
  it('no name and no id anywhere, and a workout name that only one trainee has is not said', async () => {
    for (const id of ['t1', 't2', 't3', 't4']) { person(id, { is_academy: true, academy_band_id: 'b1', group_id: null }); db.week(WEEK, 'pushed', { workouts: [workout(2, true, { name: `Own of ${id}` })] }, { athlete_id: id }); }
    for (const id of ['a', 'b', 'c', 'd']) ran(id, { answer: [6, true] });
    const text = JSON.stringify((await page()).body) + JSON.stringify((await page(`before=${WED}`)).body);
    expect(text).not.toMatch(/Name |Own of|"r\d|"t\d|example\.test/);
    expect(await group('level-4')).toMatchObject({ planned: 4, workout: null });
  });
});

describe('GET /api/quality-summary', () => {
  it('a day with no mark says so, with no numbers; the week shows which days are marked', async () => {
    ran('a', { day: WED, free: true });
    expect((await page(`date=${WED}`)).body).toEqual({ updatedAt: at(WED, '10:00').toISOString(), minPeople: 4, date: WED, weekMarked: [TUE], day: { date: WED, state: 'not_marked' } });
  });
  it('today before the first run, and a marked day still to come', async () => {
    db.tables.weekly_plans[0].parsed_workouts = plan(workout(2, true), workout(3, true), workout(4, true));
    expect((await page('')).body.day).toMatchObject({ date: WED, state: 'no_runs_yet', total: { ran: 0 } });
    expect((await page('date=2026-12-31')).body.day).toEqual({ date: '2026-12-31', state: 'upcoming' });
  });
  it('a draft of the week marks nothing', async () => {
    db.tables.weekly_plans[0].status = 'draft';
    expect((await page()).body.day).toEqual({ date: TUE, state: 'not_marked' });
  });
  it('earlier days: marked ones only, newest first, in pages, to an end', async () => {
    for (const w of ['2026-12-20', '2026-12-13']) db.week(w, 'pushed', plan(workout(2, true), workout(3)));
    const first = (await page(`before=${WED}&limit=2`)).body;
    expect(first.days.map((d: { date: string }) => d.date)).toEqual([TUE, '2026-12-22']);
    expect(Object.keys(first.days[0]).sort()).toEqual(['date', 'state', 'total', 'workouts']);
    const second = (await page(`before=${first.next}&limit=2`)).body;
    expect(second.days.map((d: { date: string }) => d.date)).toEqual(['2026-12-15']);
    let next = second.next, turns = 0;
    while (next && turns++ < 10) next = (await page(`before=${next}`)).body.next;
    expect(next).toBeNull();
  });
  it.each(['date=2026-02-31', 'date=2027-03-01', 'before=2020-01-01', `before=${WED}&limit=11`])('%s: 400', async (q) => {
    expect((await page(q)).status).toBe(400);
  });
  it('a runner, or staff through the academy alone, or a runner an admin views as: 403. Switch off: 404', async () => {
    for (const c of [{ role: 'runner', roles: ['runner'] }, { role: 'academy_coach', roles: ['academy_coach'] }]) {
      h.caller = { athleteId: 'a', isStaff: false, isSuperUser: false, ...c };
      expect((await page()).status).toBe(403);
    }
    h.caller = { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
    db.tables.feature_enablements.length = 0;
    expect((await page()).status).toBe(404);
  });
  it.each(['weekly_plans', 'athlete_activities', 'workout_attendance', 'groups', 'academy_bands', 'activity_plan_matches', 'workout_feedback', 'pain_reports', 'athlete_pack_history', 'athlete_devices', 'workout_deliveries', 'app_settings'])('%s not read: 500, never zeros', async (table) => {
    ran('a'); db.fails(table);
    expect(await page()).toEqual({ status: 500, body: { error: 'Could not read the summary', code: 'internal' } });
  });
});

describe('the 08:00 push', () => {
  it('how many ran and answered yesterday, with no effort and no pain; a withheld group is not mentioned', async () => {
    ran('a', { answer: [6, true] }); ran('b', { answer: [7] }); ran('c', { answer: [8] }); ran('d', { answer: [9] }); ran('x');
    expect(await go()).toBe(2);
    expect(sent().map((s) => s.athleteId)).toEqual(['boss', 'coach']);
    expect(sent()[0].copy('he')).toMatchObject({ title: 'סיכום האימון של יום שלישי', body: 'רצו 4 מתוך 5. עד עכשיו ענו 4. דבוקה 1: 4/5' });
    expect(sent()[0].copy('en').body).toContain('4 of 5 ran. 4 answered so far.');
    expect(sent()[0].url).toBe(`/dashboard/staff/daily-summary?date=${TUE}`);
  });
  it('fewer than four answered: only how many ran, and the page of that day', async () => {
    ran('a', { answer: [6] }); await go();
    expect(body()).toBe('רצו 1 מתוך 5. דבוקה 1: 1/5');
    expect(sent()[0].url).toBe(`/dashboard/staff/daily-summary?date=${TUE}`);
  });
  it('the page comes before its push: off for everybody = nothing is read or taken; for one = that one only', async () => {
    ran('a'); db.tables.feature_enablements.splice(1, 1);
    expect(await go()).toBe(0);
    expect([sent(), db.tables.app_settings]).toEqual([[], []]);
    on('quality_summary_page', 'coach');
    expect(await go('08:10')).toBe(1);
    expect(sent().map((s) => s.athleteId)).toEqual(['coach']);
  });
  it.each<[string, string, string[], boolean, boolean]>([
    ['a club coach', 'coach', [], false, true], ['a runner who is a coach too', 'runner', ['coach'], false, true], ['an admin who is a coach and an academy manager too', 'admin', ['coach', 'academy_manager'], false, true],
    ['the super user', 'runner', [], true, true], ['a runner', 'runner', [], false, false], ['an academy coach', 'academy_coach', [], false, false], ['an academy manager', 'academy_manager', ['academy_coach'], false, false],
  ])('%s: told once or not at all, and the page answers the same people', async (_n, role, extra, isSuperUser, may) => {
    person('who', { role, extra_roles: extra, is_super_user: isSuperUser, group_id: null }); ran('a'); await go();
    expect(sent().filter((s) => s.athleteId === 'who')).toHaveLength(may ? 1 : 0);
    h.caller = { athleteId: 'who', role, roles: [role, ...extra], isStaff: may, isSuperUser };
    expect((await page()).status).toBe(may ? 200 : 403);
  });
  it('under the management switch, which whoever muted it does not get on the phone', async () => {
    ran('a'); await go();
    expect(sent()[0]).toMatchObject({ kind: 'quality_summary', category: 'management' });
    expect(KIND_CATEGORY.quality_summary).toBe('management');
    expect([isPushCategoryMuted('management', { management: false }, true, 'coach'), isPushCategoryMuted('management', {}, true, 'admin')]).toEqual([true, false]);
  });
  it('08:00 in Israel on both sides of a clock change: 05:00 UTC in summer, 06:00 in winter', async () => {
    for (const [week, day, morning, off, due] of [['2027-03-21', '2027-03-25', '2027-03-26', '06:00', '05:00'], ['2027-10-24', '2027-10-30', '2027-10-31', '05:00', '06:00']]) {
      h.sent.length = 0; db.tables.athlete_activities.length = 0;
      const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
      db.week(week, 'pushed', plan(workout(dow, true)));
      for (const id of ['a', 'b', 'c', 'd']) ran(id, { day, of: dow, answer: [6] });
      const utc = (time: string) => { const t = new Date(`${morning}T${time}:00Z`); vi.setSystemTime(t); return runQualityMorningSummary(db.client as never, t); };
      expect([morning, await utc(off), await utc(due)]).toEqual([morning, 0, 2]);
      expect(body()).toBe('רצו 4 מתוך 5. עד עכשיו ענו 4. דבוקה 1: 4/5');
    }
  });
  it('more than a thousand runs, places and pain reports in a day: nobody is left out', async () => {
    for (let i = 0; i < 1100; i++) {
      const id = `m${String(i).padStart(4, '0')}`;
      person(id); ran(id, { answer: [6] });
      db.tables.athlete_activities[i].start_time = `${TUE}T05:30:00`;
      db.tables.workout_attendance.push({ athlete_id: id, group_label: 'דבוקה 1', week_start_date: WEEK, day_of_week: 2, attending: true });
      db.tables.pain_reports.push({ id: `pr${id}`, athlete_id: id, withdrawn_at: null, created_at: '2026-12-29T08:00:00Z' });
    }
    await go();
    expect(body()).toBe('רצו 1100 מתוך 1105. עד עכשיו ענו 1100. דבוקה 1: 1100/1105');
    expect((await group('pack-1')).answers).toEqual({ answered: 1100, effort: 6, pain: 1100 });
  }, 60_000);
  const LOST: Result = { status: 'fulfilled', value: { subscriptions: 0, delivered: 0, lost: true } };
  it('one got nothing at all: once more, that one only, and the day is done', async () => {
    ran('a'); let turn = 0;
    h.answers = (id) => (id === 'coach' && turn++ === 0 ? LOST : OK);
    expect(await go()).toBe(2);
    expect(sent().map((s) => s.athleteId)).toEqual(['boss', 'coach', 'coach']);
    expect(await go('08:05')).toBe(0);
    expect(sent()).toHaveLength(3);
  });
  it.each<[string, Result]>([['nothing', LOST], ['an error before it left', { status: 'rejected', reason: new Error('x') }]])('everybody got %s: the day is given back, and the next tick sends', async (_n, answer) => {
    ran('a'); h.answers = () => answer;
    expect(await go()).toBe(0);
    expect(db.tables.app_settings.map((r) => r.key)).not.toContain(summaryKey(WED));
    h.answers = null; h.sent.length = 0;
    expect(await go('08:05')).toBe(2);
    expect(await go('08:10')).toBe(0);
    expect(sent()).toHaveLength(2);
  });
  it.each<[string, object]>([
    ['a phone gave no answer', { subscriptions: 1, delivered: 0, unsure: true, lost: true }], ['the send broke in the middle', { subscriptions: 1, delivered: null, lost: true }], ['muted, or no phone: it is in their inbox', { subscriptions: 0, delivered: 0 }],
  ])('%s: never a second time', async (_n, value) => {
    ran('a'); h.answers = () => ({ status: 'fulfilled', value });
    await go(); await go('08:05');
    expect(sent()).toHaveLength(2);
  });
  it('only from 08:00 to 09:00, once a day, and two ticks together send once', async () => {
    ran('a');
    expect([await go('07:55'), await go('09:00')]).toEqual([0, 0]);
    await Promise.all([go(), go()]);
    expect(await go('08:05')).toBe(0);
    expect(sent()).toHaveLength(2);
  });
  it.each([
    ['nobody ran', () => {}],
    ['a "no"', () => { ran('a'); db.tables.weekly_plans[0].parsed_workouts = plan(workout(2, false)); }],
    ['no mark', () => { ran('a'); db.tables.weekly_plans[0].parsed_workouts = plan(workout(2)); }],
    ['a week not published', () => { ran('a', { free: true }); db.tables.weekly_plans[0].status = 'draft'; }],
    ['nobody to tell', () => { ran('a'); for (const id of ['coach', 'boss']) Object.assign(db.tables.athletes.find((p) => p.id === id)!, { role: 'runner', is_super_user: false }); }],
  ])('%s: nothing goes out, and the weeks are not read again that morning', async (_n, make) => {
    make();
    expect(await go()).toBe(0);
    expect(db.tables.app_settings.map((r) => r.key)).toContain(summaryKey(WED));
    db.fails('weekly_plans');
    expect(await go('08:05')).toBe(0);
    expect(sent()).toEqual([]);
  });
  it('the workout was moved to Wednesday in the plan: Thursday morning, not Wednesday', async () => {
    db.tables.weekly_plans[0].parsed_workouts = plan(workout(3, true));
    ran('a', { free: true }); ran('a', { day: WED });
    expect(await go()).toBe(0);
    expect(await go('08:00', '2026-12-31')).toBe(2);
  });
  it.each([['coaches', ['coach']], ['managers', ['boss']], ['all', ['boss', 'coach']]])('the setting %s', async (to, ids) => {
    db.tables.app_settings.push({ key: SUMMARY_TO_KEY, value: to });
    ran('a'); await go();
    expect(sent().map((s) => s.athleteId)).toEqual(ids);
  });
  it('on for one person: only they get it. Off, or no row: nothing is read or written', async () => {
    ran('a');
    db.tables.feature_enablements.length = 0; on('quality_morning_summary', 'boss'); on('quality_summary_page', 'boss');
    await go();
    expect(sent().map((s) => s.athleteId)).toEqual(['boss']);
    h.sent.length = 0; db.tables.app_settings.length = 0;
    db.tables.feature_enablements[0].enabled = false;
    expect(await go()).toBe(0);
    db.tables.feature_enablements.length = 0;
    expect(await go()).toBe(0);
    expect([sent(), db.tables.app_settings]).toEqual([[], []]);
  });
  it('the switch not read: nothing, no failed tick, and the next one sends', async () => {
    ran('a'); db.fails('feature_enablements');
    expect(await go()).toBe(0);
    db.fails(null);
    expect(await go('08:05')).toBe(2);
  });
  it.each(['app_settings', 'weekly_plans', 'athletes', 'athlete_activities', 'workout_attendance', 'groups', 'activity_plan_matches', 'workout_feedback', 'pain_reports'])('%s not read: nothing goes out, the tick is told, and the next one sends', async (table) => {
    ran('a', { answer: [6] });
    db.fails(table);
    await expect(go()).rejects.toBeTruthy();
    expect(sent()).toEqual([]);
    db.fails(null);
    expect(await go('08:05')).toBe(2);
    expect(db.tables.app_settings.map((r) => r.key)).toContain(summaryKey(WED));
  });
});
