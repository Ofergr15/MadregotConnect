import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/**
 * Item 151, switch `native_month_plan_vs_run`: GET /api/coach/athlete/[id]/month with the planned and run time and pace of each
 * day, end to end over the in-memory PostgREST stand-in. Fixed clock: Wednesday 2026-12-16, noon in Israel.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  feed_items: ['activity_id', 'athlete_id', 'visibility', 'payload', 'deleted_at'],
};
let second: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return second; }, SECOND_WORKOUT_SHOWN_FROM: null, SECOND_WORKOUT_CLUB_FROM: null }));
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
let broken: string | null = null;
const open = () => createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === broken ? { code: '57014', message: 'down' } : null) });
let mem = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const state = { on: false, flagDown: false };
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (k: string) => {
    if (k === 'native_month_plan_vs_run' && state.flagDown) throw new Error('down');
    return k === 'coach_runner_month' || (k === 'native_month_plan_vs_run' && state.on);
  },
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied: null, caller: { email: '', athleteId: 'coach-1', isStaff: true, isSuperUser: false, canApprove: false, isCoreRunner: false, role: 'coach', roles: ['coach'] } }),
}));

const { GET } = await import('@/app/api/coach/athlete/[id]/month/route');
const { computeRunnerMonth } = await import('@/lib/coach/runner-month');
const { clearYouthCache } = await import('@/lib/youth/world');

const NOW = new Date('2026-12-16T10:00:00Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const pace = (type: string, meters: number, min: number, max: number) => ({ type, durationType: 'distance', durationValue: meters, targetType: 'pace', targetPaceMinPerKm: min, targetPaceMaxPerKm: max });
const WEEK = { workouts: [
  // One pace from end to end.
  { dayOfWeek: 0, name: 'Steady', distanceMinKm: 10, distanceMaxKm: 10, steps: [pace('active', 10000, 290, 310)] },
  // Intervals: the work has one pace, the whole run has not.
  { dayOfWeek: 1, name: 'Intervals', steps: [pace('warmup', 3000, 330, 350), pace('interval', 5000, 230, 240), pace('cooldown', 2000, 330, 350)] },
  // Fifty minutes, no pace.
  { dayOfWeek: 2, name: 'Minutes', steps: [{ type: 'active', durationType: 'time', durationValue: 3000 }] },
  // Two paces of work.
  { dayOfWeek: 3, name: 'Two paces', steps: [pace('active', 5000, 300, 300), pace('active', 3000, 240, 240)] },
  // Until the lap button: the app would have to invent its time.
  { dayOfWeek: 5, name: 'Open', distanceMinKm: 8, distanceMaxKm: 8, steps: [{ type: 'active', durationType: 'open' }] },
] };
const run = (id: string, day: string, meters: number, sec: number, over: object = {}) => ({
  id, athlete_id: A, start_time: `${day}T06:00:00Z`, distance: meters, duration: sec + 60, moving_duration: sec,
  average_pace: meters ? sec / (meters / 1000) : null, average_hr: null, activity_type: 'running', source: 'garmin', ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  state.on = false; state.flagDown = false; broken = null; second = null;
  mem = open(); clearYouthCache();
  mem.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: null });
  mem.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'Runner', avatar_url: null, group_id: 'g1', is_academy: false, created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null });
  for (const [i, w] of ['2026-11-29', '2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'].entries()) {
    mem.tables.weekly_plans.push({ id: `p${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: WEEK, created_at: '2026-11-01T00:00:00Z', status: 'pushed' });
  }
  mem.tables.athlete_activities.push(
    run('steady', '2026-12-06', 10000, 3050), run('reps', '2026-12-07', 7200, 2160), run('short', '2026-12-08', 5400, 1800),
    run('two', '2026-12-09', 8000, 2220), run('extra', '2026-12-10', 4100, 1440), run('indoor', '2026-12-12', 0, 1500, { activity_type: 'treadmill_running' }),
    run('late', '2026-12-06', 5200, 1740, { start_time: '2026-12-06T17:00:00Z' }),
  );
  mem.tables.feed_items.push(
    { activity_id: 'steady', athlete_id: A, visibility: 'club', payload: { hiddenFields: ['pace'] }, deleted_at: null },
    { activity_id: 'short', athlete_id: A, visibility: 'private', payload: {}, deleted_at: null },
  );
});

const get = async () => {
  const res = await GET(new Request(`https://x.test/api/coach/athlete/${A}/month?month=2026-12`), { params: Promise.resolve({ id: A }) });
  expect(res.status).toBe(200);
  return res.text();
};
type Day = Record<string, unknown> & { date: string; runs: Array<Record<string, unknown>> };
const days = (text: string): Day[] => JSON.parse(text).weeks.flatMap((w: { days: Day[] }) => w.days);
const day = (text: string, date: string) => days(text).find((d) => d.date === date)!;
const FIELDS = ['plannedSec', 'plannedMinSec', 'plannedMaxSec', 'plannedPace', 'plannedPaceMin', 'plannedPaceMax', 'actualSec', 'actualPace', 'durationSec', 'pace'];
const only = (o: Record<string, unknown>) => Object.fromEntries(FIELDS.filter((k) => k in o).map((k) => [k, o[k]]));

describe('with the switch off', () => {
  // The same test run over 78b13f858, the commit before the switch, gives this very text.
  it('the answer is the one from before it, byte for byte', async () => {
    const text = await get();
    expect(createHash('sha256').update(text).digest('hex')).toBe('e404a6a7ccd596151239fefba6eef5418a55ffbb55dbb7fcefeed0a8dcb0b537');
    expect(FIELDS.filter((k) => text.includes(`"${k}"`))).toEqual([]);
  });

  it('a switch that was not read is off', async () => {
    const off = await get();
    state.flagDown = true;
    expect(await get()).toBe(off);
  });
});

describe('with the switch on', () => {
  beforeEach(() => { state.on = true; });

  it('adds fields and changes none', async () => {
    const on = await get();
    state.on = false;
    const bare = JSON.parse(on);
    for (const w of bare.weeks) for (const d of w.days) for (const o of [d, ...d.runs]) for (const k of FIELDS) delete o[k];
    expect(JSON.stringify(bare)).toBe(await get());
  });

  it('a workout of one pace: its time and both ends of its pace, and those of its run', async () => {
    const d = day(await get(), '2026-12-06');
    expect(only(d)).toEqual({ plannedSec: 3000, plannedPace: 300, plannedPaceMin: 290, plannedPaceMax: 310, actualSec: 3050, actualPace: 305 });
    expect(d.runs).toEqual([{ id: 'steady', km: 10, durationSec: 3050, pace: 305 }, { id: 'late', km: 5.2, durationSec: 1740, pace: 335 }]);
  });

  it('intervals: the pace of the work, and never the average of the whole run beside it', async () => {
    const d = day(await get(), '2026-12-07');
    expect(d).toMatchObject({ plannedPace: 235, plannedPaceMin: 230, plannedPaceMax: 240, actualSec: 2160 });
    expect(d).not.toHaveProperty('actualPace');
    expect(d.runs).toEqual([{ id: 'reps', km: 7.2, durationSec: 2160, pace: 300 }]);
  });

  it('a workout in minutes has its time and no pace', async () => {
    expect(only(day(await get(), '2026-12-08'))).toEqual({ plannedSec: 3000, actualSec: 1800 });
  });

  it('two paces of work: no pace between them; a time nobody wrote is not said', async () => {
    const text = await get();
    expect(only(day(text, '2026-12-09'))).toEqual({ plannedSec: 2220, actualSec: 2220 });
    expect(only(day(text, '2026-12-11'))).toEqual({});
  });

  it('a run with no workout, and one with no distance', async () => {
    const text = await get();
    expect(only(day(text, '2026-12-10'))).toEqual({});
    expect(day(text, '2026-12-10').runs).toEqual([{ id: 'extra', km: 4.1, durationSec: 1440, pace: 351 }]);
    expect(day(text, '2026-12-12').runs).toEqual([{ id: 'indoor', km: null, durationSec: 1500 }]);
  });

  it('two workouts on a day: each with its own numbers', async () => {
    second = '2026-12-06';
    const own = normalizeParsedWorkouts({ workouts: [{ ...WEEK.workouts[0], partKind: 'morning' }, { dayOfWeek: 0, name: 'Evening', partKind: 'evening', steps: [pace('active', 5000, 330, 330)] }] } as never) as { workouts: Array<{ workoutKey: string }> };
    mem.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: A, week_start_date: '2026-12-06', parsed_workouts: own, created_at: '2026-11-20T00:00:00Z', status: 'pushed' });
    for (const [i, id] of ['steady', 'late'].entries()) mem.tables.activity_plan_matches.push({ athlete_id: A, weekly_plan_id: 'own', workout_key: own.workouts[i].workoutKey, activity_id: id });
    const d = day(await get(), '2026-12-06');
    expect(only(d)).toMatchObject({ plannedSec: 3000, plannedPace: 300, actualSec: 3050, actualPace: 305 });
    expect((d.sameDay as Day[]).map(only)).toEqual([{ plannedSec: 1650, plannedPace: 330, actualSec: 1740, actualPace: 335 }]);
  });

  it('nobody knows whose pack\'s paces they are: nothing of the plan, and the run is the run', async () => {
    const { sessionNumbers } = await import('@/lib/coach/runner-month-numbers');
    const { buildPlannedWorkout, assessWorkout } = await import('@/lib/academy/adherence');
    const planned = buildPlannedWorkout({ ...WEEK.workouts[0], workoutKey: 'k' } as never, '2026-12-06');
    const w = assessWorkout(planned, { id: 'r', date: '2026-12-06', distance: 10000, duration: 3050, averagePace: 305 });
    const say = (over: object) => sessionNumbers({ ...w, ...over }, { noGrade: false, onePace: new Set(['k']) }, '2026-12-16', () => 'all');
    expect(sessionNumbers(w, { noGrade: true, onePace: new Set(['k']) }, '2026-12-16', () => 'all')).toEqual({ actualSec: 3050 });
    expect(say({})).toMatchObject({ plannedSec: 3000, actualSec: 3050, actualPace: 305 });
    expect(Object.keys(say({ notJudged: true })).filter((k) => k.startsWith('actual'))).toEqual([]);
  });
});

/** The rules of the run's page (api/activities/details): the runner and staff are told all, the rest by the runner's own marks. */
describe('what this viewer may see of a run', () => {
  const month = (over: object) => computeRunnerMonth(mem.client, { athleteId: A, month: '2026-12', scope: null, now: NOW, numbers: { athleteId: 'x', isStaff: false, isSuperUser: false, ...over } })
    .then((m) => JSON.stringify(m));

  it('staff and the runner: a hidden pace and a run marked for its author only are there, as on its page', async () => {
    state.on = true;
    const staff = await get();
    expect(day(staff, '2026-12-06')).toMatchObject({ actualPace: 305 });
    expect(day(staff, '2026-12-08').runs[0]).toMatchObject({ durationSec: 1800, pace: 333 });
    expect(mem.log.some((q) => JSON.stringify(q).includes('feed_items'))).toBe(false);
    expect(await month({ athleteId: A })).toBe(await month({ isStaff: true }));
  });

  it('anyone else: a stored pace is ignored (31.12.2026), pace and time show; a run marked for its author only has neither', async () => {
    const text = await month({});
    const steady = day(text, '2026-12-06');
    expect(steady).toMatchObject({ plannedPace: 300, actualSec: 3050, actualPace: 305 });
    expect(steady.runs[0]).toEqual({ id: 'steady', km: 10, durationSec: 3050, pace: 305 });
    expect(only(day(text, '2026-12-08'))).toEqual({ plannedSec: 3000 });
    expect(only(day(text, '2026-12-08').runs[0])).toEqual({});
    expect(day(text, '2026-12-10').runs[0]).toMatchObject({ pace: 351 });
    expect(text).not.toMatch(/hidden|private|only.?me/i);
  });

  it('marks that were not read: no pace of anyone (a run for its author only cannot be told apart)', async () => {
    broken = 'feed_items';
    const text = await month({});
    expect(days(text).flatMap((d) => [d, ...d.runs]).filter((o) => 'pace' in o || 'actualPace' in o)).toEqual([]);
  });
});
