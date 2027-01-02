import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryDb } from './helpers/memory-db';

let ids = 0;
const uid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

/**
 * SECOND_WORKOUT_FROM and SECOND_WORKOUT_SHOWN_FROM as they ship, null: every answer is byte for byte what it was before
 * the second workout was written. `fixtures/second-workout-null.json` holds the sha256 of each answer, made by this very
 * file on 373c245df, which has none of that code. A change of one of these answers for another reason: run it with
 * SECOND_WORKOUT_GOLDEN=<path> to write the file again, after reading what changed.
 */

vi.setConfig({ testTimeout: 60_000 });
const COACH = uid(), RUNNER = uid(), GROUP = uid(), PLAN = uid();
let who: Record<string, unknown>;
const staff = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const own = { ...staff, athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'athlete', roles: ['athlete'] };
const verified = async () => ({ denied: null, caller: who });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: () => verified(), requireStaffCaller: () => verified(), requireCallerForAthlete: () => verified() }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<typeof import('@/lib/features/server')>()), isFeatureEnabled: async () => false }));
vi.mock('@/lib/academy/me-reads', async (orig) => ({ ...(await orig<typeof import('@/lib/academy/me-reads')>()), loadTraineeUnread: async () => 0 }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-27', MON = '2026-12-28', TUE = '2026-12-29', WED = '2026-12-30';
const km = (dayOfWeek: number, name: string, n: number, more: object = {}) => ({
  dayOfWeek, name, description: '', ...more,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }],
}) as unknown as ParsedWorkout;
const plan = (workouts: ParsedWorkout[], more: object = {}) => db.tables.weekly_plans.push({
  id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z',
  parsed_workouts: normalizeParsedWorkouts({ workouts }), ...more,
});
const run = (date: string, hour: string, metres: number, pace = 315) => {
  const id = uid(), duration = Math.round(metres * pace / 1000);
  db.tables.athlete_activities.push({
    id, athlete_id: RUNNER, start_time: `${date}T${hour}:00Z`, distance: metres, duration, moving_duration: duration, average_pace: pace,
    activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1,
    laps: Array.from({ length: Math.round(metres / 1000) }, () => ({ distance: 1000, duration: pace, averagePace: pace })),
  });
  return id;
};
const key = (i: number) => db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey as string;
const match = (activity: string, i: number) => db.tables.activity_plan_matches.push({
  id: uid(), activity_id: activity, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: key(i), group_number: 1, match_method: 'auto', score: 90,
});
const report = async () => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: RUNNER, keepDetail: true })).athletes[0].week;
const get = async (path: string, mod: Promise<{ GET: (r: Request) => Promise<Response> }>) => {
  const res = await (await mod).GET(new Request(`http://x/api/academy/${path}`, { headers: { authorization: 'Bearer x' } }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: await res.json() as any };
};
const graded = async () => (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client as never, { weeks: [WEEK], runsTo: WED, scope: null }))[0];
const grid = async () => (await (await import('@/lib/coach/team-grid')).computeTeamGrid(db.client as never, { scope: null })).packs[0].runners[0];
const roster = async () => (await (await import('@/lib/coach/roster-server')).computeRoster(db.client as never, {} as never)).runners.find((r) => r.id === RUNNER)!;
const board = () => get(`week-board?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-board/route'));
const me = async () => {
  const res = await get(`me?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/me/route'));
  // `unplanned` came later and on purpose (a463fe4b9): the runs no workout claimed. traineeHomeRuns checks it; the rest is as it was.
  const { unplanned: _unplanned, ...week } = res.body.week;
  return { ...res, body: { ...res.body, week } };
};
const day = (more = '') => get(`workout?athleteId=${RUNNER}&date=${TUE}${more}`, import('@/app/api/academy/workout/route'));
const home = async () => {
  vi.setSystemTime(new Date(`${TUE}T19:00:00+02:00`));
  const { body } = await get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
  vi.setSystemTime(new Date(`${WED}T09:00:00+02:00`));
  return body;
};
const builder = async () => {
  const { GET } = await import('@/app/api/plan-builder/weeks/[week]/route');
  const res = await GET(new Request(`http://x/api/plan-builder/weeks/${WEEK}?athleteId=${RUNNER}`) as never, { params: Promise.resolve({ week: WEEK }) });
  // `lastParts` came later and on purpose: the highest part number each day has used. It is checked by its own tests; the rest is as it was.
  const { lastParts: _lastParts, ...body } = await res.json() as Record<string, unknown>;
  return { status: res.status, body };
};
/** Every answer that holds a number of this week. */
const everything = async () => {
  const { buildWeeklyReport, mailParams } = await import('@/lib/academy/weekly-report');
  return {
    // One field more since 31.12.2026 (lib/coach/effort-today); the rest is still held to the old bytes.
    report: await report(), graded: await graded(), grid: await grid(), roster: { ...await roster(), effortToday: undefined }, board: (await board()).body, me: (await me()).body, first: (await day()).body,
    queue: (await get(`queue?weekStart=${WEEK}`, import('@/app/api/academy/queue/route'))).body,
    coachToday: (await get('coach-today', import('@/app/api/academy/coach-today/route'))).body,
    members: (await get(`members?weekStart=${WEEK}`, import('@/app/api/academy/members/route'))).body,
    home: await home(),
    second: (await day(`&workoutKey=${key(2)}`)).body,
    month: (await get(`month?athleteId=${RUNNER}&month=2026-12`, import('@/app/api/academy/month/route'))).body,
    weekView: (await get(`week-view?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-view/route'))).body,
    weekVsPlan: (await get(`week-vs-plan?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-vs-plan/route'))).body,
    dashboard: (await get('coach-dashboard', import('@/app/api/academy/coach-dashboard/route'))).body,
    trends: (await get('trends?weeks=2', import('@/app/api/academy/trends/route'))).body,
    adherence: (await get(`adherence?weekStart=${WEEK}`, import('@/app/api/academy/adherence/route'))).body,
    runnerMonth: await (await import('@/lib/coach/runner-month')).computeRunnerMonth(db.client as never, { athleteId: RUNNER, month: '2026-12', scope: null }),
    evidence: await (await import('@/lib/academy/coach-tools-server')).loadEvidence(db.client as never, [RUNNER], { [RUNNER]: 252 }, WED),
    streaks: await (await import('@/lib/academy/missed-streak-server')).loadMissedStreaks(db.client as never, [RUNNER], '2027-01-02', 1),
    builder: await builder(),
    mail: mailParams(await buildWeeklyReport(WEEK)), preview: (await import('@/lib/academy/report-preview')).reportRows({ athletes: [{ athleteId: RUNNER, name: 'R', week: await report() }] as never }),
  };
};

const lift = { steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 2400, targetType: 'open' }] };
const cases: Record<string, () => void> = {
  'only the second was run': () => {
    plan([km(1, 'easy', 5), km(2, 'long one', 10), km(2, 'short one', 6)]);
    match(run(MON, '06:00', 5000), 0); match(run(TUE, '18:00', 6000), 2);
  },
  'both were run': () => {
    plan([km(1, 'easy', 5), km(2, 'בוקר', 10), km(2, 'ערב', 6)]);
    match(run(TUE, '06:00', 10000), 1); match(run(TUE, '18:00', 6000), 2);
  },
  'only the first, and nobody knows whose the run is': () => { plan([km(1, 'easy', 5), km(2, 'long one', 10), km(2, 'short one', 6)]); run(TUE, '18:00', 15800); },
  'none was run, one is optional': () => { plan([km(1, 'easy', 5), km(2, 'long one', 10), km(2, 'short one', 6, { optional: true })]); },
  'strength before the run': () => {
    plan([km(1, 'easy', 5), km(2, 'כוח', 0, lift), km(2, 'short one', 6)]);
    match(run(TUE, '18:00', 6000), 2);
  },
  "the club's week": () => {
    plan([km(1, 'easy', 5), km(2, 'long one', 10), km(2, 'short one', 6)], { athlete_id: null });
    match(run(TUE, '18:00', 6000), 2);
  },
};

const FILE = join(process.cwd(), 'src/__tests__/fixtures/second-workout-null.json');
const golden: Record<string, Record<string, string>> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
const made: typeof golden = {};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${WED}T09:00:00+02:00`) });
  await import('@/lib/academy/report');
}, 120_000);
afterAll(() => {
  vi.useRealTimers();
  if (process.env.SECOND_WORKOUT_GOLDEN) writeFileSync(process.env.SECOND_WORKOUT_GOLDEN, `${JSON.stringify(made, null, 1)}\n`);
});
beforeEach(() => {
  who = staff;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true, has_garmin: true, garmin_last_sync_at: '2027-01-02T08:00:00Z' });
});

it.each(Object.keys(cases))('%s: the same bytes as before', async (name) => {
  ids = 100;
  cases[name]();
  const all = await everything();
  if (process.env.SECOND_WORKOUT_RAW) writeFileSync(`${process.env.SECOND_WORKOUT_RAW}-${Object.keys(cases).indexOf(name)}.json`, JSON.stringify(all, null, 1));
  // An answer that is an error proves nothing.
  expect(Object.entries(all).filter(([, v]) => !v || (v as { error?: unknown }).error).map(([k]) => k)).toEqual([]);
  expect(all.builder.status).toBe(200);
  made[name] = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24)]));
  if (!process.env.SECOND_WORKOUT_GOLDEN) expect(made[name]).toEqual(golden[name]);
});
