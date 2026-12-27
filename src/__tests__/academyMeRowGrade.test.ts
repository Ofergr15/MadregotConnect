import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assessWorkout, buildPlannedWorkout, DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import type { ParsedWorkout } from '@/lib/ai/types';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';

/**
 * GET /api/academy/me: every row of the week says what the week board says of it, in `excuse` and `compliance`.
 * Additive: `status` stays as it was, and a read that failed leaves the field out.
 */

vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: 'a1' } }) }));

const computeAcademyWeekAdherence = vi.fn();
vi.mock('@/lib/academy/report', async () => {
  const utils = await import('@/lib/utils');
  return {
    computeAcademyWeekAdherence: () => computeAcademyWeekAdherence(),
    computeAthleteWeekHistory: async () => [],
    sundayOf: (d?: string | null) => utils.planWeekStartOf(d),
    extractWorkouts: () => [],
  };
});
const loadPlanBasis = vi.fn();
vi.mock('@/lib/academy/book-server', async (original) => ({ ...(await original<object>()), loadPlanBasis: () => loadPlanBasis() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: DEFAULT_TOLERANCES }) }));
vi.mock('@/lib/academy/thread-server', () => ({ traineeUnreadCount: async () => 0 }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => ({}) }));

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { code: string; message: string } | null };
const tables: Record<string, Row[]> = {};
/** A read that fails: of this table, when it selects this column. */
let failing: { table: string; column: string } | null = null;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const filters: Array<(r: Row) => boolean> = [];
      let fails = false;
      const rows = () => (tables[table] || []).filter((r) => filters.every((f) => f(r)));
      const answer = (data: unknown): Answer => (fails ? { data: null, error: { code: '57014', message: 'read failed' } } : { data, error: null });
      const q: Record<string, unknown> = {
        select: (columns: string) => { fails = failing?.table === table && columns.includes(failing.column); return q; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === undefined || r[c] === v); return q; },
        in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
        maybeSingle: async () => answer(rows()[0] ?? null),
        then: (ok: (a: Answer) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer(rows())).then(ok, bad),
      };
      for (const same of ['or', 'is', 'not', 'gte', 'lte', 'lt', 'order', 'limit', 'range']) q[same] = () => q;
      return q;
    },
  }),
}));

const { GET } = await import('@/app/api/academy/me/route');

/** Last week: every day of it is over, whatever day the test runs on. */
const WEEK = addDaysToDateStr(planWeekStartOf(), -7);
const day = (n: number) => addDaysToDateStr(WEEK, n);
const EASY: ParsedWorkout = {
  dayOfWeek: 0, name: 'ריצה קלה',
  steps: [{ order: 0, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' } as never],
};

/** 8 km easy on day `n`; `run`: what was run. `minutes`: the coach wrote "40–60 minutes", as in academyWeekBoardRoute. */
function row(n: number, run: { km: number; min: number } | null, o: { optional?: boolean; minutes?: boolean } = {}) {
  const workout = { ...EASY, dayOfWeek: n, ...(o.optional ? { optional: true } : {}) };
  const actual = run ? { id: `r${n}`, date: day(n), distance: run.km * 1000, duration: run.min * 60 } : null;
  const graded = assessWorkout(buildPlannedWorkout(workout, day(n)), actual);
  if (o.minutes) Object.assign(graded.duration, { planned: 2400, plannedMax: 3600, estimated: false, written: true });
  return { ...graded, execution: null, workPace: null, detail: { workout, laps: [], verdict: null, efforts: null } };
}
const week = (...workouts: Array<ReturnType<typeof row>>) => computeAcademyWeekAdherence.mockResolvedValue({
  weekStart: WEEK, weekEnd: day(6), tolerances: DEFAULT_TOLERANCES,
  athletes: [{ athleteId: 'a1', name: 'Demo', week: { plannedCount: workouts.length, completedCount: 0, completionRate: 0, avgScore: 0, workouts } }],
});
const rows = async (): Promise<Row[]> => {
  const res = await GET(new Request(`http://x/api/academy/me?athleteId=a1&weekStart=${WEEK}`));
  expect(res.status).toBe(200);
  return (await res.json()).week.workouts;
};
const synced = (daysAgo: number) => { tables.athletes[0].garmin_last_sync_at = new Date(Date.now() - daysAgo * 86_400_000).toISOString(); };

beforeEach(() => {
  failing = null;
  tables.athletes = [{
    id: 'a1', name: 'Demo Trainee', avatar_url: null, is_academy: true, academy_coach_id: null, academy_band_id: null,
    academy_pace_offset_sec: null, academy_joined_on: null, garmin_auth: true, strava_auth: false,
  }];
  synced(0);
  loadPlanBasis.mockResolvedValue({ scale: 1, referenceSec: 300, drawAtSec: 300, fromClub: false });
});

describe('the rows of the home and the week board', () => {
  it('compliance: the board\'s colour, by time when the coach wrote minutes; `status` is as before', async () => {
    week(row(0, { km: 8, min: 45 }), row(1, { km: 5, min: 30 }), row(2, { km: 10.4, min: 60 }), row(3, { km: 8.3, min: 30 }, { minutes: true }), row(4, null));
    const all = await rows();
    expect(all.map((r) => r.compliance)).toEqual([
      { color: 'green', caret: null },
      { color: 'yellow', caret: 'down' },
      { color: 'yellow', caret: 'up' },
      { color: 'yellow', caret: 'down' }, // the km were enough, 30 of 40 minutes were not
      { color: 'red', caret: null },
    ]);
    expect(all.map((r) => (r.status as { kind: string }).kind)).toEqual(['done', 'partial', 'done', 'done', 'missed']);
    expect(all.every((r) => !('excuse' in r))).toBe(true);
  });

  it('excuse: optional, before joining, or the watch stopped sending; `status` still says missed', async () => {
    tables.athletes[0].academy_joined_on = day(2);
    week(row(0, null), row(3, null, { optional: true }), row(4, null));
    const joined = await rows();
    expect(joined.map((r) => r.excuse)).toEqual(['beforeJoin', 'optional', undefined]);
    expect(joined.map((r) => (r.compliance as { color: string }).color)).toEqual(['grey', 'grey', 'red']);
    expect(joined.map((r) => r.status)).toEqual([{ kind: 'missed' }, { kind: 'missed' }, { kind: 'missed' }]);

    synced(20);
    week(row(4, null));
    expect(await rows()).toMatchObject([{ excuse: 'noData', compliance: { color: 'grey', caret: null }, status: { kind: 'missed' } }]);
  });

  it('a failed read leaves the field out instead of guessing', async () => {
    week(row(3, null, { optional: true }), row(4, null), row(5, { km: 5, min: 30 }));
    const said = async () => (await rows()).map((r) => [r.excuse, (r.compliance as { color: string } | undefined)?.color]);
    expect(await said()).toEqual([['optional', 'grey'], [undefined, 'red'], [undefined, 'yellow']]);

    // Did the watch stop sending? Not known, so "not done" is not known either.
    failing = { table: 'athletes', column: 'garmin_last_sync_at' };
    expect(await said()).toEqual([['optional', 'grey'], [undefined, undefined], [undefined, 'yellow']]);

    // When did they join? The narrow select answers without the day.
    failing = { table: 'athletes', column: 'academy_joined_on' };
    delete tables.athletes[0].academy_joined_on;
    expect(await said()).toEqual([['optional', 'grey'], [undefined, undefined], [undefined, 'yellow']]);
    synced(20); // nor is "the watch stopped" the reason: the day may be before they joined
    expect(await said()).toEqual([['optional', 'grey'], [undefined, undefined], [undefined, 'yellow']]);
    synced(0);
    tables.athletes[0].academy_joined_on = null;

    // How long was the plan for this trainee? Not known, so the run has no colour.
    failing = { table: 'academy_tests', column: 'test_date' };
    expect(await said()).toEqual([['optional', 'grey'], [undefined, 'red'], [undefined, undefined]]);
    failing = null;
    loadPlanBasis.mockRejectedValue(new Error('timeout'));
    expect(await said()).toEqual([['optional', 'grey'], [undefined, 'red'], [undefined, undefined]]);
    expect((await rows()).map((r) => (r.status as { kind: string }).kind)).toEqual(['missed', 'missed', 'partial']);
  });
});

describe('the trainee\'s own record', () => {
  it('not read is an error, not "not a member"', async () => {
    week(row(4, null));
    const ask = () => GET(new Request(`http://x/api/academy/me?athleteId=a1&weekStart=${WEEK}`));
    failing = { table: 'athletes', column: 'is_academy' }; // both selects of it
    const res = await ask();
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('isMember');

    failing = null;
    tables.athletes[0].is_academy = false;
    expect(await (await ask()).json()).toEqual({ isMember: false, weekStart: WEEK });
  });
});
