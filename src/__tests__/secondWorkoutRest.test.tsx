// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The last places that knew one workout a day: the coach's month, the weekly story's score, the roster's strip and pace
 * signs, the members' sums, and on the website the week board and the trainee's home. From the start day on each says
 * both; with no start day each is byte for byte what it was (GOLDEN: made by this very file on aecae2617).
 */
let from: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, SECOND_WORKOUT_SHOWN_FROM: null }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let answers: Record<string, unknown> = {};
const asked: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), pendingAthleteIds: async () => new Set() }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null) => { if (key) asked.push(key); return { data: key ? answers[key.split('?')[0]] : undefined, isLoading: false, mutate: async () => undefined }; },
}));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
let v2 = true;
vi.mock('@/lib/trainee/v2', async (orig) => ({ ...(await orig<object>()), useTraineeV2: () => v2 }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard',
}));
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T10:00:00Z') });

const RUNNER = 'aaaaaaaa-0000-4000-8000-000000000001', WEEK = '2026-12-27', MON = '2026-12-28', TUE = '2026-12-29', WED = '2026-12-30';
const km = (dayOfWeek: number, name: string, n: number) => ({
  dayOfWeek, name, description: '', distanceMinKm: n, distanceMaxKm: n,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'pace', targetPaceMinPerKm: 330, targetPaceMaxPerKm: 360 }],
});
const ran = (date: string, i: number, metres: number, pace = 345) => {
  const id = `r${i}`, duration = metres * pace / 1000;
  db.tables.athlete_activities.push({ id, athlete_id: RUNNER, start_time: `${date}T05:00:00Z`, distance: metres, duration, moving_duration: duration, average_pace: pace, activity_type: 'running', source: 'garmin' });
  db.tables.activity_plan_matches.push({ id: `m${id}`, activity_id: id, athlete_id: RUNNER, weekly_plan_id: 'p1', workout_key: db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey, group_number: 1, match_method: 'auto', score: 90 });
};
beforeEach(() => {
  v2 = true; from = WEEK; answers = {}; asked.length = 0;
  db = createMemoryDb({ schema: SCHEMA });
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  db.tables.groups.push({ id: 'g1', name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: 'g1', status: 'active', approved: true, is_academy: true, role: 'athlete', availability: 'active', created_at: '2025-01-01T00:00:00Z' });
  // Monday 5; Tuesday 10 and 6, only the 10 run; Wednesday 8 and 4, both run.
  db.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z',
    parsed_workouts: normalizeParsedWorkouts({ workouts: [km(1, 'monday', 5), km(2, 'tue morning', 10), km(2, 'tue evening', 6), km(3, 'wed morning', 8), km(3, 'wed evening', 4)] } as never) });
  ran(MON, 0, 5000); ran(TUE, 1, 10000); ran(WED, 3, 8000); ran(WED, 4, 4000);
});
afterEach(cleanup);

const month = async () => (await import('@/lib/coach/month-summary')).computeMonthSummary(db.client as never, { side: 'academy', scope: new Set([RUNNER]), namesAcademy: true });
const week = async () => (await import('@/lib/coach/week-summary')).computeWeekSummary(db.client as never, { side: 'academy', scope: new Set([RUNNER]), namesAcademy: true });
const roster = async () => (await (await import('@/lib/coach/roster-server')).computeRoster(db.client as never, {} as never)).runners[0];
const story = async () => (await (await import('@/lib/week-story/server')).loadWeekStory(db.client as never, RUNNER, '2027-01-02', 21))!.academy;

const T = he as never;
const show = (ui: React.ReactElement) => render(<NextIntlClientProvider locale="he" messages={T} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>).container;
const row = (date: string, name: string, color: string, more: object = {}) => ({
  date, dayOfWeek: new Date(`${date}T12:00:00Z`).getUTCDay(), name, compliance: { color, caret: null, ratio: null, measure: null }, plannedM: 10000, actualM: color === 'green' ? 10000 : null, plannedSec: 3000, actualSec: null,
  plannedPace: null, actualPace: null, onWatch: false, steps: [], note: null, activityId: null, load: null, plannedLoad: null, marks: {}, offLine: null, comment: null, plannedRpe: null, ...more,
});
const totals = { doneKm: 10, plannedKm: 20, doneCount: 1, plannedCount: 2, doneSec: 0, plannedSec: 6000, plannedLoad: null, doneLoad: null };
const board = (second: object | null) => ({
  weekStart: WEEK, weekEnd: '2027-01-02', today: '2026-12-31', athlete: { id: 'a', name: 'R' }, coachName: null, thresholdSec: 270, referenceSec: 270, fromClub: false,
  totals: { ...totals, ...(second ? { all: { ...totals, doneKm: 16, plannedKm: 26, doneCount: 2, plannedCount: 3 } } : {}) },
  workouts: [row(TUE, 'first one', 'green', second ? { sameDay: [second] } : {}), row('2027-01-01', 'friday', 'grey')],
  unplanned: [{ activityId: 'r9', date: TUE, distanceM: 6000, durationSec: 1800, load: null, ...(second ? { sameDay: true } : {}) }], canPlan: false,
});
const weekBoard = async () => { const { WeekBoard } = await import('@/components/academy/book/WeekBoard'); return show(<WeekBoard athleteId="a" />); };
const card = (date: string, title: string, more: object = {}) => ({ date, title, kind: 'easy', distanceM: 10000, durationSec: 3000, bar: [], note: null, onWatch: false, done: false, expectedLoad: null, paceBasis: 'own', pace: null, ...more });
const homeOf = (sameDay?: object[]) => ({
  isMember: true, date: '2026-12-31', focus: 'today', dayState: 'workout', weekStart: WEEK, card: card('2026-12-31', 'morning run', sameDay ? { sameDay } : {}), next: null, prevKind: null,
  athlete: { name: 'R', gender: null }, coach: null, unread: 0, test: null, canWatch: true, form: { status: 'computing', pending: 1 }, body: { sleep: null, rhr: null, missing: [] }, race: null, yesterday: null, invitation: null, paceUpdate: null,
});
const home = async () => { const { TraineeToday } = await import('@/components/trainee/TraineeToday'); return show(<TraineeToday athleteId="a" firstName="R" />); };
const sha = (x: unknown) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex').slice(0, 16);

const GOLDEN: Record<string, string> = {
  month: '6f0b243238b6c0b1', week: '2e8e3fc2a0ac5010', roster: 'd08e8b15fa3be43c', story: '1590ceb6c55951f5',
  board: '811831e9f36210ff', boardBefore: '372ec83dec137460', home: '0f4d61a90b8390ab',
};

describe('no start day', () => {
  it('every answer is the one of before', async () => {
    from = null;
    // One field more since 31.12.2026 (lib/coach/effort-today); the rest is still held to the old bytes.
    const made: Record<string, string> = { month: sha(await month()), week: sha(await week()), roster: sha({ ...await roster(), effortToday: undefined }), story: sha(await story()) };
    answers = { '/api/academy/week-board': board(null) };
    made.board = sha((await weekBoard()).innerHTML);
    cleanup();
    v2 = false;
    made.boardBefore = sha((await weekBoard()).innerHTML);
    cleanup();
    v2 = true;
    answers = { '/api/academy/week-board': board(null), '/api/academy/today': homeOf() };
    made.home = sha((await home()).innerHTML);
    if (process.env.PRINT_GOLDEN) console.log('MADE', JSON.stringify(made));
    expect(made).toEqual(GOLDEN);
  }, 60_000);
});

describe('from the start day on', () => {
  it('the coach\'s month and week count each workout', async () => {
    expect((await month()).totals).toMatchObject({ sessionsPlanned: 5, sessionsDone: 4, plannedKm: 33 });
    expect((await week()).totals).toMatchObject({ sessionsPlanned: 5, sessionsDone: 4 });
    from = null;
    expect((await month()).totals).toMatchObject({ sessionsPlanned: 3, sessionsDone: 3, plannedKm: 23 });
  }, 60_000);
  it('the roster\'s day: part of it when one was missed, and the km and names of both', async () => {
    const strip = (await roster()).strip;
    expect(strip[1]).toMatchObject({ s: 'done', plannedKm: 5, name: 'monday' });
    expect(strip[2]).toMatchObject({ s: 'partial', plannedKm: 16, name: 'tue morning + tue evening' });
    expect(strip[3]).toMatchObject({ s: 'done', plannedKm: 12, km: 12 });
  }, 60_000);
  it('the roster reads the pace of an easy second workout too', async () => {
    // Three of the four easy runs were far too fast, and one of the three is a second workout.
    for (const r of db.tables.athlete_activities) if (r.id !== 'r1') { r.average_pace = 280; r.duration = r.moving_duration = (r.distance as number) * 0.28; }
    expect((await roster()).offBand).toMatchObject({ n: 3, of: 4 });
    from = null;
    expect((await roster()).offBand).toBeNull();
  }, 60_000);
  it('the weekly story\'s score holds the one that was missed', async () => {
    const on = (await story())!.score!;
    from = null;
    expect(on).toBeLessThan((await story())!.score!);
  }, 60_000);
  it('the coach\'s and the academy\'s sums hold both, and so does each trainee on the website', async () => {
    const { membersOfAll, rollupTeam, rollupCoaches, rollupGroups } = await import('@/lib/academy/members');
    const m = { athleteId: 'a', name: 'R', groupId: 'g', groupName: 'G', plannedCount: 2, completedCount: 2, completionRate: 1, weekKm: 0, totalKm: 0, weekRuns: 0, weekDurationMin: 0, totalRuns: 0, attention: [], approved: true, hasWatch: true };
    const two = { ...m, all: { plannedCount: 4, completedCount: 2 } };
    for (const rollup of [(x: unknown) => rollupTeam([x] as never), (x: unknown) => rollupCoaches([x] as never)[0], (x: unknown) => rollupGroups([x] as never)[0]]) {
      expect([rollup(m).completionRate, rollup(two).completionRate]).toEqual([1, 0.5]);
    }
    const one = { members: [m] } as never;
    expect(membersOfAll(one)).toBe(one);
    expect(membersOfAll({ members: [two] } as never)).toMatchObject({ members: [{ plannedCount: 4, completedCount: 2, completionRate: 0.5 }] });
  });
  it('a square of a day with a missed workout is red, whichever came first', async () => {
    const { squareByDay } = await import('@/components/academy/tools/shared');
    const sq = (color: string, label = color) => ({ dayOfWeek: 2, label, color }) as never;
    expect(squareByDay([sq('red'), sq('green')]).get(2)!.color).toBe('red');
    expect(squareByDay([sq('green'), sq('red')]).get(2)!.color).toBe('red');
    expect(squareByDay([sq('planned', 'a'), sq('planned', 'b')]).get(2)!.label).toBe('b');
  });
});

describe('the website', () => {
  const sheets = () => asked.filter((k) => k.startsWith('/api/academy/workout?'));
  it('the week board: both are rows, both are counted, the second\'s run is not "not planned", and it opens its own sheet', async () => {
    answers = { '/api/academy/week-board': board(row(TUE, 'second one', 'green', { workoutKey: 'k 2', activityId: 'r9', actualM: 6000, plannedM: 6000 })) };
    const c = await weekBoard();
    expect(c.textContent).toContain('first one');
    expect(c.textContent).toContain('26');
    expect(c.textContent).not.toContain((he as unknown as { trainee: { week: { unplanned: string } } }).trainee.week.unplanned);
    fireEvent.click(Array.from(c.querySelectorAll('button')).find((b) => b.textContent!.includes('second one'))!);
    await vi.waitFor(() => expect(sheets().at(-1) ?? 'none').toContain('workoutKey=k%202'));
  }, 60_000);
  it('the trainee\'s home shows both of today, and each opens its own', async () => {
    const second = row('2026-12-31', 'evening run', 'grey', { workoutKey: 'k 2' });
    answers = { '/api/academy/today': homeOf([card('2026-12-31', 'evening run', { workoutKey: 'k 2' })]), '/api/academy/week-board': { ...board(null), workouts: [row('2026-12-31', 'morning run', 'grey', { sameDay: [second] })] } };
    const c = await home();
    expect(c.textContent).toContain('morning run');
    fireEvent.click(Array.from(c.querySelectorAll('button')).find((b) => b.textContent!.includes('evening run'))!);
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('h2')).filter((h) => h.textContent === 'evening run').length).toBe(2));
  }, 60_000);
});
