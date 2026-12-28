import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * The mark "their plan is written outside the system", its second effect: with no week of their own the club's week does not judge
 * them, and "no plan" is not a gap. A trainee in a pack, the club's week with runs on Sunday, Tuesday and Wednesday, and one run
 * on Monday. Thursday 2026-12-24, 10:00 in Israel. Synthetic only.
 */
vi.setConfig({ testTimeout: 60_000 });
const NOW = new Date('2026-12-24T10:02:00+02:00');
const [WEEK, BEFORE] = ['2026-12-20', '2026-12-13'];
const [T, OTHER, BOSS] = Array.from({ length: 3 }, uid);
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let down: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const caller = { athleteId: BOSS, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true };
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));

const { computeAcademyWeekAdherence } = await import('@/lib/academy/report');
const { loadMissedStreaks } = await import('@/lib/academy/missed-streak-server');
const { computeRoster } = await import('@/lib/coach/roster-server');
const { loadTraineeToday } = await import('@/lib/academy/today-server');
const { loadGradedWeeks } = await import('@/lib/coach/graded-weeks-server');
const { GET: members } = await import('@/app/api/academy/members/route');
const { isClubMatch, loadNoClubWeek, matchIsTheirs, noClubWeekFor, withoutClubWeeksNotTheirs } = await import('@/lib/plans/club-week');
const { forgetSwitch, planOutsideFrom } = await import('@/lib/watch/monitor-only');
const { forgetEasyUse } = await import('@/lib/watch/easy-hold');
const { buildPlanWeekStatus } = await import('@/lib/academy/week-status');

const run = (dayOfWeek: number) => ({ dayOfWeek, name: 'ריצה קלה', description: '', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000 }] });
const plan = (athlete_id: string | null, days: number[], week = WEEK) => {
  const id = uid();
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: week, status: 'pushed', created_at: '2026-12-10T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts: days.map(run) } as never) });
  return id;
};
const ran = (athlete_id: string, day: string) => db.tables.athlete_activities.push({
  id: uid(), athlete_id, start_time: `${day}T06:00:00Z`, distance: 5000, duration: 1800, moving_duration: 1800, average_pace: 360, activity_type: 'running', source: 'garmin',
});
const on = (enabled = true) => db.tables.feature_enablements.push({ feature: 'plan_kept_outside', scope_type: 'club', scope_id: '*', enabled });
const mark = (set_at: string | null = '2026-12-22T08:00:00Z') => db.tables.feature_enablements.push({ feature: 'plan_kept_outside_person', scope_type: 'athlete', scope_id: T, enabled: true, set_at });
const week = async (id = T, weekStart = WEEK) => (await computeAcademyWeekAdherence({ weekStart, onlyAthleteIds: [T, OTHER] })).athletes.find((a) => a.athleteId === id)!;
const seen = async (id = T, weekStart = WEEK) => { const w = await week(id, weekStart); return [w.week.plannedCount, w.week.unmatched?.length, !!w.noPlan]; };
const member = async (id = T) => {
  const r = await members(new Request(`http://x/api/academy/members?weekStart=${WEEK}`));
  return ((await r.json()) as { members: Array<Record<string, unknown>> }).members.find((m) => m.athleteId === id)!;
};
const streaks = async () => (await loadMissedStreaks(db.client as never, [T, OTHER], '2026-12-24', 3)).people.map((p) => p.name).sort();

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  clearYouthCache();
  down = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === down ? { code: '57014', message: 'timeout' } : null) });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push({ id: 'g1', name: 'Group 1' });
  for (const [id, name] of [[T, 'marked'], [OTHER, 'other']]) {
    db.tables.athletes.push({ id, name, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', role: 'runner', extra_roles: [], group_id: 'g1', academy_coach_id: BOSS, academy_band_id: null,
      has_garmin: true, garmin_auth: 'x', garmin_last_sync_at: '2026-12-24T06:12:00Z', created_at: '2026-01-01T00:00:00Z', availability: 'active' });
    ran(id, '2026-12-21');
  }
  plan(null, [0, 2, 3]);
  plan(null, [0, 2, 3], BEFORE);
});

describe('the academy\'s report', () => {
  it('the switch is off: a mark changes nothing', async () => {
    const plain = await week();
    expect(plain.week.plannedCount).toBe(3);
    mark();
    expect(await week()).toEqual(plain);
    on(false);
    expect(await week()).toEqual(plain);
  });
  it('marked, no week of their own: nothing planned, no verdict, the run is shown; somebody not marked is judged as before', async () => {
    const other = await week(OTHER);
    on(); mark();
    expect(await seen()).toEqual([0, 1, true]);
    expect(await week(OTHER)).toEqual(other);
  });
  it('with a week of their own: judged by it', async () => {
    on(); mark();
    plan(T, [1]);
    const w = await week();
    expect([w.week.plannedCount, w.week.completedCount, !!w.noPlan]).toEqual([1, 1, false]);
  });
  it('a week before the mark keeps its scores; a mark with no date holds for every week', async () => {
    const before = await week(T, BEFORE);
    expect(before.week.plannedCount).toBe(3);
    on(); mark();
    expect(await week(T, BEFORE)).toEqual(before);
    db.tables.feature_enablements.pop(); mark(null);
    expect((await seen(T, BEFORE))[0]).toBe(0);
  });
  it('the mark set late on Saturday night is of the new week', async () => {
    on(); mark('2026-12-19T22:30:00Z'); // 00:30 on Sunday in Israel
    expect([(await seen(T, BEFORE))[0], (await seen())[0]]).toEqual([3, 0]);
  });
  it('taken off: judged by the club\'s week again', async () => {
    const plain = await week();
    on(); mark();
    db.tables.feature_enablements.at(-1)!.enabled = false;
    expect(await week()).toEqual(plain);
  });
  it('not read: the screen stands, as without the mark', async () => {
    const plain = await week();
    on(); mark();
    down = 'feature_enablements';
    expect(await week()).toEqual(plain);
  });
});

describe('what stands on it', () => {
  it('missed in a row: a marked trainee is not on the list', async () => {
    expect(await streaks()).toEqual(['marked', 'other']);
    on(); mark();
    expect(await streaks()).toEqual(['other']);
    plan(T, [0, 2, 3]);
    expect(await streaks()).toEqual(['marked', 'other']);
  });
  it('the members list: no "no plan" and no low share; for others as before', async () => {
    expect((await member()).attention).toContain('low_adherence');
    on(); mark();
    const m = await member();
    expect([m.plannedCount, m.completionRate, m.planOutside, 'hasPersonalPlan' in m]).toEqual([0, null, true, false]);
    expect(m.attention).not.toContain('no_plan');
    expect(m.attention).not.toContain('low_adherence');
    const o = await member(OTHER);
    expect([o.plannedCount, o.hasPersonalPlan, 'planOutside' in o]).toEqual([3, false, false]);
    db.tables.weekly_plans.length = 0;
    expect((await member(OTHER)).attention).toContain('no_plan');
    expect((await member()).attention).not.toContain('no_plan');
    plan(T, [1]);
    const own = await member();
    expect([own.plannedCount, own.hasPersonalPlan, 'planOutside' in own]).toEqual([1, true, false]);
  });
  it('the club\'s roster: nothing planned for them', async () => {
    const planned = async () => Object.fromEntries((await computeRoster(db.client as never, { now: NOW, week: WEEK })).runners.map((r) => [r.name, JSON.stringify(r)]));
    const plain = await planned();
    on(); mark();
    const now = await planned();
    expect(now.other).toBe(plain.other);
    expect(now.marked).not.toBe(plain.marked);
  });
  it('their home and the graded weeks: the club\'s workout is not their day, and grades nothing', async () => {
    const day = async (id: string) => { const { payload } = await loadTraineeToday(db.client as never, id, { now: new Date('2026-12-23T08:00:00+02:00') } as never); return JSON.stringify(payload); };
    const graded = async () => Object.fromEntries((await loadGradedWeeks(db.client as never, { weeks: [WEEK], runsTo: '2026-12-24', scope: null })).map((r) => [(r as unknown as { athlete: { id: string } }).athlete?.id ?? (r as unknown as { id: string }).id, JSON.stringify(r)]));
    const plain = [await day(T), await day(OTHER)], was = await graded();
    expect(plain[0]).toContain('"dayState":"workout"');
    on(); mark();
    expect(await day(T)).toContain('"dayState":"noPlan"');
    expect(await day(OTHER)).toBe(plain[1]);
    const now = await graded();
    expect([now[OTHER] === was[OTHER], now[T] === was[T]]).toEqual([true, false]);
  });
  it('the week\'s tiles: not among those with no plan', () => {
    const entry = (o: object) => ({ athleteId: 'a', name: 'א', hasGarmin: true, connection: 'live', planWorkouts: 0, sendableWorkouts: 0, unsentDays: [], uncheckedDays: [], ...o });
    const none = { rows: [], summary: {}, needsAttention: [] } as never;
    expect(buildPlanWeekStatus([entry({})] as never, none, { weekStart: WEEK })).toMatchObject({ noPlan: 1 });
    expect(buildPlanWeekStatus([entry({ monitorOnly: true })] as never, none, { weekStart: WEEK })).toMatchObject({ noPlan: 0, needs: [], monitorOnly: ['א'] });
  });
});

describe('the two switches are one read', () => {
  const ask = async () => { const from = db.log.length; const out = await planOutsideFrom(db.client as never, [T, OTHER]); return { out: [...out], reads: db.log.slice(from).filter((q) => q.table === 'feature_enablements').length }; };
  const easy = () => db.tables.feature_enablements.push({ feature: 'easy_week_club_person', scope_type: 'athlete', scope_id: OTHER, enabled: true, set_at: '2026-12-20T08:00:00Z' });
  beforeEach(() => { forgetSwitch(); forgetEasyUse(); });
  it('both off: one read, whether or not this server knows already that nobody is on an easy week', async () => {
    expect(await ask()).toEqual({ out: [], reads: 1 });
    expect(await ask()).toEqual({ out: [], reads: 1 });
  });
  it('a mark with its switch off is not read; on, both answers are as they were', async () => {
    mark(); easy();
    expect(await ask()).toEqual({ out: [[OTHER, WEEK]], reads: 1 });
    on();
    expect(await ask()).toEqual({ out: [[OTHER, WEEK], [T, WEEK]], reads: 2 });
  });
  it('a row of the switch for one person is not the club\'s', async () => {
    mark();
    db.tables.feature_enablements.push({ feature: 'plan_kept_outside', scope_type: 'athlete', scope_id: T, enabled: true });
    expect((await ask()).out).toEqual([]);
  });
  it('the read of both failed: the switch is asked for by itself', async () => {
    on(); mark();
    let first = true;
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { if (t === 'feature_enablements' && first) { first = false; throw new Error('no answer'); } return from(t); }) as never);
    expect((await ask()).out).toEqual([[T, WEEK]]);
  });
});

describe('the one rule (lib/plans/club-week.ts)', () => {
  const club = { athlete_id: null, week_start_date: WEEK };
  it('one runner\'s rows and stored matches: the club\'s go, their own and those made by hand stay', async () => {
    const rows = [club, { ...club, week_start_date: BEFORE }];
    expect(await withoutClubWeeksNotTheirs(db.client as never, T, rows)).toEqual(rows);
    on(); mark();
    expect(await withoutClubWeeksNotTheirs(db.client as never, T, rows)).toEqual([rows[1]]);
    expect(await withoutClubWeeksNotTheirs(db.client as never, OTHER, rows)).toEqual(rows);
    const theirs = await matchIsTheirs(db.client as never, [T, OTHER], rows);
    expect([theirs(T, club, 'auto'), theirs(T, club, 'manual'), theirs(T, { ...club, athlete_id: T }, 'auto'), theirs(T, rows[1], 'auto'), theirs(OTHER, club, 'auto')])
      .toEqual([false, true, true, true, true]);
    expect(isClubMatch(club, 'auto')).toBe(true);
  });
  it('the matcher does not know the mark: it deletes what is not theirs, and a mark can be taken off', async () => {
    on(); mark();
    expect((await loadNoClubWeek(db.client as never, [T]))(T, WEEK)).toBe(true);
    expect((await loadNoClubWeek(db.client as never, [T], { stored: true }))(T, WEEK)).toBe(false);
    const matcher = readFileSync('src/lib/plans/match-athlete-activities.ts', 'utf8');
    expect(matcher.match(/loadNoClubWeek\([^)]*\)/g)).toEqual(['loadNoClubWeek(supabase, [athleteId], { stored: true })']);
  });
  it('the home and the reminder, which ask about every week, know it too', async () => {
    on(); mark();
    const noClub = noClubWeekFor([{ id: T, group_id: 'g1' }], [], { ids: new Set(), failed: false } as never, { everyWeek: true, outside: await planOutsideFrom(db.client as never, [T]) });
    expect([noClub(T, WEEK), noClub(T, BEFORE)]).toEqual([true, false]);
  });
  it('everybody who holds the rows already passes the marks', () => {
    for (const f of ['academy/report', 'academy/load-server', 'academy/morning-reminder-server', 'academy/today-server', 'coach/roster-server', 'coach/graded-weeks-server']) {
      const calls = readFileSync(`src/lib/${f}.ts`, 'utf8').split('\n').filter((l) => /noClubWeekFor\(/.test(l));
      expect(calls.length, f).toBeGreaterThan(0);
      for (const l of calls) expect(l, f).toMatch(/outside \}/);
    }
  });
});
