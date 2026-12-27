// A runner who changed packs: every past day is measured by the pack they were in that day (athlete_pack_history), on the
// roster, the team grid, the km by week, the pack's week and the club summary alike. It was the pack of today.
// The real readers on a memory database. Synthetic people only. Now is Wednesday 2026-12-16, noon in Israel.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid, type QueryLog } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { computeRoster } = await import('@/lib/coach/roster-server');
const { computeWeekKm } = await import('@/lib/coach/week-km');
const { computeTeamGrid } = await import('@/lib/coach/team-grid');
const { loadPackWeekAggregate } = await import('@/lib/club/pack-week');
const { loadClubSummary } = await import('@/lib/club/summary');

const NOW = new Date('2026-12-16T10:00:00Z'), LAST = '2026-12-06', WEEK = '2026-12-13';
const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'approved_at', 'status', 'approved', 'role', 'is_test_account'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source', 'laps', 'executed_workout', 'elevation_gain'],
  workout_feedback: ['athlete_id', 'pain', 'pain_detail', 'difficulty', 'created_at'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
  pain_reports: ['id', 'athlete_id', 'area', 'created_at', 'status'],
  pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status'],
};
/** Forty minutes on Sunday, Monday and Tuesday: 10 km for pack 1 (4:00), 8 km for pack 3 (5:00). */
const forty = (dayOfWeek: number, sec: number, o: object = {}) => ({ dayOfWeek, name: 'טמפו', steps: [{ type: 'active', targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec, durationType: 'time', durationValue: 2400, ...o }] });
const ONE_LIST = { workouts: [0, 1, 2].map((d) => forty(d, 240, { group2Pace: { min: 260, max: 260 }, group3Pace: { min: 300, max: 300 } })) };
const of = (sec: number, days = [0, 1, 2]) => ({ workouts: days.map((d) => forty(d, sec)) });
const PER_PACK = { group1: of(240), group2: of(260), group3: of(300) };

const seed = (parsed: object, schema: Record<string, string[]> = SCHEMA) => {
  db = createMemoryDb({ schema, maxRows: 1000, fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null) });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal } }));
  for (const w of [LAST, WEEK]) db.tables.weekly_plans.push({ id: w, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: parsed, status: 'pushed', created_at: '2026-12-01T00:00:00Z' });
  for (const id of ['m', 'x', 'y', 'z']) runner(id, 'g1');
};
const runner = (id: string, group_id: string | null) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: id, avatar_url: null, group_id, is_academy: false, created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', is_test_account: false });
const ran = (id: string, week: string, secs: number[]) => secs.forEach((sec, d) => {
  const day = `2026-12-${String(Number(week.slice(8)) + d).padStart(2, '0')}`;
  db.tables.athlete_activities.push({ id: `${id}-${day}`, athlete_id: id, start_time: `${day}T06:00:00Z`, distance: 2400000 / sec, duration: 2400, moving_duration: 2400, average_pace: sec, average_hr: null, activity_type: 'running', source: 'garmin', laps: null, executed_workout: null, elevation_gain: 0 });
});
/** As move_athlete_group (326) and recordPackChange write a first move. */
const moved = (id: string, from: string | null, to: string, day: string) => {
  if (from) db.tables.athlete_pack_history.push({ id: uid(), athlete_id: id, group_id: from, from_date: '2000-01-01', created_at: `${day}T09:00:00Z`, changed_by: 'seed' });
  db.tables.athlete_pack_history.push({ id: uid(), athlete_id: id, group_id: to, from_date: day, created_at: `${day}T09:00:00Z`, changed_by: 'coach' });
};

/** What each staff screen says of `m`, last week and this one. */
async function screens() {
  const r = (await computeRoster(db.client as never, { now: NOW })).runners.find((x) => x.id === 'm')!;
  const km = (await computeWeekKm(db.client as never, { scope: null, weeks: 2, now: NOW })).runners.find((x) => x.id === 'm')!;
  const cells = (await computeTeamGrid(db.client as never, { scope: null, center: '2026-12-13', now: NOW })).packs.flatMap((p) => p.runners).find((x) => x.id === 'm')!.cells;
  const sum = (from: string, to: string) => cells.filter((c) => c.date >= from && c.date < to).reduce((s, c) => s + (c.plannedKm ?? 0), 0);
  return { pct: r.accuracy.slice(-2).map((a) => a.pct), km: km.weeks.map((w) => w.planned), grid: [sum(LAST, WEEK), sum(WEEK, '2026-12-20')], weekTarget: r.weekTarget };
}
const trend = async (id = 'g1') => (await loadPackWeekAggregate(db.client as never, id, { now: NOW }))!.trend!.slice(-2);

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); fails = () => false; });

describe.each([['one list', ONE_LIST], ['a list per pack', PER_PACK]])('%s', (_n, parsed) => {
  beforeEach(() => {
    seed(parsed);
    ran('m', LAST, [300, 300, 300]);
    for (const id of ['x', 'y', 'z']) { ran(id, LAST, [240, 240, 240]); ran(id, WEEK, [240, 240, 240]); }
  });

  it('moved from pack 3 to pack 1 on Sunday: last week is pack 3\'s, this week pack 1\'s, on every screen', async () => {
    moved('m', 'g3', 'g1', WEEK); ran('m', WEEK, [240, 240, 240]);
    expect(await screens()).toEqual({ pct: [100, 100], km: [24, 30], grid: [24, 30], weekTarget: 30 });
    expect((await trend()).map((t) => [t.kmPlanned, t.donePct])).toEqual([[114, 100], [120, 100]]);
  });

  it('moved in the middle of the week: each day by the pack of that day, from the day of the move on', async () => {
    moved('m', 'g3', 'g1', '2026-12-14'); ran('m', WEEK, [300, 240, 240]);
    expect(await screens()).toEqual({ pct: [100, 100], km: [24, 28], grid: [24, 28], weekTarget: 28 });
    expect((await trend()).map((t) => t.kmPlanned)).toEqual([114, 118]);
  });

  it('two moves in one day: the later one', async () => {
    moved('m', 'g3', 'g2', WEEK); ran('m', WEEK, [240, 240, 240]);
    db.tables.athlete_pack_history.push({ id: uid(), athlete_id: 'm', group_id: 'g1', from_date: WEEK, created_at: `${WEEK}T10:00:00Z`, changed_by: 'coach' });
    expect((await screens()).km).toEqual([24, 30]);
  });

  it('changed again with no row for it: from the last known move on, the pack of today', async () => {
    moved('m', 'g3', 'g2', WEEK); ran('m', WEEK, [240, 240, 240]);
    expect((await screens()).km).toEqual([24, 30]);
  });

  it('no date of a move is known: the pack of today, as before', async () => {
    ran('m', WEEK, [240, 240, 240]);
    expect((await screens()).km).toEqual([30, 30]);
    // In no pack before: what they had to run then is not written anywhere.
    moved('m', null, 'g1', WEEK);
    expect((await screens()).km).toEqual([30, 30]);
  });

  it('the history cannot be read: an error where a runner\'s own weeks are graded, no grade in the pack week', async () => {
    moved('m', 'g3', 'g1', WEEK); ran('m', WEEK, [240, 240, 240]);
    fails = (q) => q.table === 'athlete_pack_history';
    await expect(computeRoster(db.client as never, { now: NOW })).rejects.toMatchObject({ message: expect.any(String) });
    await expect(computeWeekKm(db.client as never, { scope: null, weeks: 2, now: NOW })).rejects.toMatchObject({ message: expect.any(String) });
    expect((await trend()).map((t) => t.donePct)).toEqual([null, null]);
    expect((await loadClubSummary(db.client as never, { isStaff: true }, NOW)).adherence.club.slice(-2)).toEqual([100, 100]);
  });
});

it('the history table is not there yet: the pack of today, with its grades', async () => {
  const { athlete_pack_history: _none, ...before } = SCHEMA;
  seed(ONE_LIST, before);
  ran('m', LAST, [240, 240, 240]); ran('m', WEEK, [240, 240, 240]);
  expect(await screens()).toMatchObject({ pct: [100, 100], km: [30, 30] });
});

it('the club summary: the sessions their own pack had that week', async () => {
  seed({ group1: of(240), group2: of(260), group3: of(300, [0, 1]) });
  for (const id of ['x', 'y', 'z']) ran(id, LAST, [240, 240, 240]);
  ran('m', LAST, [300, 300]);
  const last = async () => (await loadClubSummary(db.client as never, { isStaff: true }, NOW)).adherence.club.at(-2);
  expect(await last()).toBe(92); // pack 1's third session, "missed"
  moved('m', 'g3', 'g1', WEEK);
  expect(await last()).toBe(100);
  expect((await loadPackWeekAggregate(db.client as never, 'g1', { week: LAST, now: NOW }))!.sessionsDonePct).toBe(100);
});

it('more moves than one answer holds: the last ones count too', async () => {
  seed(ONE_LIST);
  ran('m', LAST, [300, 300, 300]); ran('m', WEEK, [240, 240, 240]);
  for (let i = 0; i < 1000; i++) db.tables.athlete_pack_history.push({ id: uid(), athlete_id: 'x', group_id: 'g1', from_date: '2000-01-01', created_at: null, changed_by: 'seed' });
  moved('m', 'g3', 'g1', WEEK);
  expect((await screens()).km).toEqual([24, 30]);
});
