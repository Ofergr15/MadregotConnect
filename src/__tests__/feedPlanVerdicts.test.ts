import { describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

/**
 * The feed's accuracy ring resolves a whole page of runs against their days' plans.
 *
 * What's worth pinning is the part a refactor could silently get wrong on screen:
 * that it really is a FIXED number of queries for the page (an N+1 here would look
 * identical and cost twenty round trips on the app's landing page), that each
 * athlete is graded against their OWN pace lane rather than whichever bucket comes
 * first in the blob (the false "slower than target" the segments route once
 * produced), that an individual plan beats the club-wide one, that a score is only
 * ever computed for the person looking, and that anything going wrong costs the
 * feed nothing at all.
 */

// Every week here follows the no-club-week rule (lib/plans/club-week-from.ts).
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
// loadAcademySettings builds its own client from env; the tolerances are the only
// thing this module wants from it.
vi.mock('@/lib/academy/settings-server', () => ({
  loadAcademySettings: () => Promise.resolve(DEFAULT_ACADEMY_SETTINGS),
}));

type Op = { table: string; calls: Array<[string, unknown[]]> };
let ops: Op[] = [];

const argOf = (op: Op, method: string) => op.calls.find(([m]) => m === method)?.[1];

let respond: (op: Op) => { data: unknown[] | null; error: unknown } = () => ({ data: [], error: null });

function chainFor(record: Op) {
  return new Proxy({}, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve(respond(record)).then(resolve, reject);
      }
      if (prop === 'maybeSingle' || prop === 'single') {
        return () => {
          const { data, error } = respond(record);
          return Promise.resolve({ data: (data || [])[0] ?? null, error });
        };
      }
      return (...args: unknown[]) => {
        record.calls.push([prop as string, args]);
        return chainFor(record);
      };
    },
  });
}

const supabase = {
  from(table: string) {
    const record: Op = { table, calls: [] };
    ops.push(record);
    return chainFor(record);
  },
} as never;

const { loadFeedPlanVerdicts, plannedFacts, mainBlockFacts, mainBlockPaceFacts } = await import('@/lib/feed/plan-verdicts');
type Viewer = Parameters<typeof loadFeedPlanVerdicts>[2];

/** A coach on the club page: grades everyone, because that is the job. */
const STAFF: Viewer = { athleteId: 'coach-athlete-id', isStaff: true };

/**
 * Most cases here are about GRADING, so they read as a coach. Who may see a score
 * is its own concern and has its own cases at the bottom.
 */
const load = (rows: Parameters<typeof loadFeedPlanVerdicts>[1], viewer: Viewer = STAFF) =>
  loadFeedPlanVerdicts(supabase, rows, viewer);

const FAST = 'aaaaaaaa-0000-0000-0000-000000000001';
const SLOW = 'aaaaaaaa-0000-0000-0000-000000000002';

/**
 * A 10 km steady run at 4:40–4:45 for group 1, with group 2 and 3 a lane slower
 * each. A single pace covering the whole session is what makes the whole-run
 * average fair to grade (computeGradedPaceBand), which is what the badge reports.
 */
const steadyRun = (dayOfWeek: number) => ({
  dayOfWeek,
  name: '10 ק״מ רצף',
  distanceMinKm: 10,
  distanceMaxKm: 10,
  steps: [{
    order: 1,
    type: 'active' as const,
    durationType: 'distance' as const,
    durationValue: 10000,
    targetType: 'pace' as const,
    targetPaceMinPerKm: 280,
    targetPaceMaxPerKm: 285,
    group2Pace: { min: 300, max: 305 },
    group3Pace: { min: 320, max: 325 },
  }],
});

/**
 * The shape most of the program is written in, and the one a whole-run average
 * cannot describe: a warm-up at one pace, then the block the session is about.
 * The average of 2 km easy + 10 km at 4:42 is neither number.
 */
const warmupThenBlock = (dayOfWeek: number) => ({
  dayOfWeek,
  name: 'חימום + 10 ק״מ בקצב',
  distanceMinKm: 12,
  distanceMaxKm: 12,
  steps: [
    {
      order: 1,
      type: 'warmup' as const,
      durationType: 'distance' as const,
      durationValue: 2000,
      targetType: 'pace' as const,
      targetPaceMinPerKm: 330,
      targetPaceMaxPerKm: 360,
    },
    {
      order: 2,
      type: 'active' as const,
      durationType: 'distance' as const,
      durationValue: 10000,
      targetType: 'pace' as const,
      targetPaceMinPerKm: 280,
      targetPaceMaxPerKm: 285,
    },
  ],
});

/** What the watch recorded for that session: 2 km at 5:45, then 10 km at 4:42. */
const warmupThenBlockLaps = [
  ...Array.from({ length: 2 }, () => ({ distance: 1000, duration: 345 })),
  ...Array.from({ length: 10 }, () => ({ distance: 1000, duration: 282 })),
];

/** One synced run: 10 km, and whatever average pace the test wants to grade. */
const run = (id: string, athleteId: string, averagePace: number, over: Record<string, unknown> = {}) => ({
  id,
  athlete_id: athleteId,
  activity_type: 'running',
  start_time: '2026-09-09T06:00:00Z', // Wednesday of the week starting 2026-09-06
  distance: 10000,
  duration: Math.round(10 * averagePace),
  moving_duration: Math.round(10 * averagePace),
  average_pace: averagePace,
  ...over,
});

/** Both athletes, one in group 1 and one in group 3, plus the shared club plan. */
function stubClub(over: { shared?: unknown[]; indiv?: unknown[]; athletes?: unknown[]; history?: unknown[] } = {}) {
  respond = (op) => {
    if (op.table === 'athletes') {
      return { data: over.athletes ?? [{ id: FAST, group_id: 'g1' }, { id: SLOW, group_id: 'g3' }], error: null };
    }
    if (op.table === 'athlete_pack_history') return { data: over.history ?? [], error: null };
    if (op.table === 'groups') {
      // resolveGroup reads these names — the club's own naming, not a placeholder.
      return { data: [{ id: 'g1', name: 'Group A - SUB 2:30' }, { id: 'g3', name: 'Group C' }], error: null };
    }
    if (op.table === 'weekly_plans') {
      // The individual query filters by athlete_id; the shared one by `is`.
      const isIndividual = op.calls.some(([m, a]) => m === 'in' && a[0] === 'athlete_id');
      return {
        data: (isIndividual ? over.indiv?.map((r) => ({ status: 'pushed', ...(r as object) })) : over.shared) ?? (isIndividual ? [] : [{
          week_start_date: '2026-09-06',
          parsed_workouts: { workouts: [steadyRun(3)] },
          created_at: '2026-09-05T00:00:00Z',
        }]),
        error: null,
      };
    }
    return { data: [], error: null };
  };
}

beforeEach(() => { ops = []; });

describe('loadFeedPlanVerdicts', () => {
  it.each([['2026-12-26', 0], ['2027-02-06', 2]])('grades a page of runs in a fixed number of queries, whatever its size: on %s', async (today, forNewRules) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T10:00:00Z`) });
    onTestFinished(() => { vi.useRealTimers(); });
    stubClub();
    const page = Array.from({ length: 12 }, (_, i) => run(`act-${i}`, i % 2 ? SLOW : FAST, 282));
    await load(page);

    // athletes + groups + pack history + individual plans + shared plans + the
    // executed workouts + the plan matches (slot and ran-with pack) + the leaders'
    // attendance marks and their packs (Q27-2) + the `pace_band_setting` flag row (off here, so no
    // band read follows) + whose week the club's is not (runners, pack history, youth list)
    // + the `athlete_workout_pieces` flag row (off here, so nothing more is read)
    // + the switch of "their plan is written outside" (off here, so no mark is read)
    // + the review group's test accounts, once for the packs and once for the marks. Not 12 of anything.
    // Switches asked in the same tick are one read (features/server.ts `enablementRows`), so the three above are two.
    // From the day before the first day in plan-execution/grade-dates.ts, the switches of its rules: one read for row 90, one
    // for the two score rules (rows 115 and 180).
    expect(ops.map(o => o.table).sort()).toEqual(
      ['activity_plan_matches', 'athlete_activities', 'athlete_pack_history', 'athlete_pack_history', 'athletes', 'athletes', 'athletes', 'athletes', 'athletes', 'feature_enablements', 'feature_enablements', 'groups', 'groups', 'pack_attendance', 'weekly_plans', 'weekly_plans', ...Array(forNewRules).fill('feature_enablements')].sort(),
    );
    // And that fifth one asks for the whole page at once, not a row at a time.
    const executed = ops.find(o => o.table === 'athlete_activities')!;
    expect(argOf(executed, 'in')?.[1]).toHaveLength(12);
  });

  it('grades each athlete against their own pace lane', async () => {
    stubClub();
    // 4:42/km: on target for group 1 (4:40–4:45), far too fast for group 3 (5:20–5:25).
    const out = await load([
      run('act-fast', FAST, 282),
      run('act-slow', SLOW, 282),
    ]);

    expect(out.get('act-fast')).toMatchObject({ status: 'graded', score: 100, direction: 'on_target' });
    expect(out.get('act-slow')).toMatchObject({ status: 'graded', direction: 'too_fast' });
    // Same run, same watch — the lane is the only difference, so the score has to
    // move with it or the ring is grading everyone against group 1.
    expect(out.get('act-slow')!.score!).toBeLessThan(100);
  });

  it('grades a run against the pack its runner was in THAT day, not today (migration 145)', async () => {
    // SLOW ran Wednesday 9.9 in group 3 and was moved to group 1 on 20.9. Read by
    // today's pack, the 5:22 that was on target for group 3 became "too slow".
    stubClub({
      athletes: [{ id: SLOW, group_id: 'g1' }],
      history: [
        { athlete_id: SLOW, group_id: 'g3', from_date: '2000-01-01', created_at: '2026-09-20T08:00:00Z' },
        { athlete_id: SLOW, group_id: 'g1', from_date: '2026-09-20', created_at: '2026-09-20T08:00:01Z' },
      ],
    });
    const out = await load([run('act-before-move', SLOW, 322)]);
    expect(out.get('act-before-move')).toMatchObject({ status: 'graded', score: 100, direction: 'on_target' });
  });

  it("prefers the athlete's own plan over the club-wide one", async () => {
    stubClub({
      indiv: [{
        athlete_id: FAST,
        week_start_date: '2026-09-06',
        // Individual plan asks for 5:20, which the club plan never mentions.
        parsed_workouts: {
          workouts: [{ ...steadyRun(3), name: 'אישי', steps: [{
            ...steadyRun(3).steps[0], targetPaceMinPerKm: 320, targetPaceMaxPerKm: 325,
          }] }],
        },
        created_at: '2026-09-05T00:00:00Z',
      }],
    });

    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.get('act-fast')).toMatchObject({ workoutName: 'אישי', direction: 'too_fast' });
  });

  it('takes the newest of duplicate plans for the same week', async () => {
    stubClub({
      shared: [
        {
          week_start_date: '2026-09-06',
          parsed_workouts: { workouts: [{ ...steadyRun(3), name: 'newest' }] },
          created_at: '2026-09-05T00:00:00Z',
        },
        {
          week_start_date: '2026-09-06',
          parsed_workouts: { workouts: [{ ...steadyRun(3), name: 'older' }] },
          created_at: '2026-09-01T00:00:00Z',
        },
      ],
    });
    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.get('act-fast')?.workoutName).toBe('newest');
  });

  it('says nothing about a day with no planned workout', async () => {
    // The plan covers Wednesday (day 3) only; this run is on the Sunday.
    const out = await load([
      run('act-sun', FAST, 282, { start_time: '2026-09-06T06:00:00Z' }),
    ]);
    expect(out.size).toBe(0);
  });

  // A running plan grades runs. "Closest to planned distance" once let a ride win.
  it('never grades a ride against a running plan', async () => {
    stubClub();
    const out = await load([
      run('act-ride', FAST, 282, { activity_type: 'cycling' }),
    ]);
    expect(out.size).toBe(0);
    // And it doesn't even ask the DB when the page has no runs on it.
    expect(ops).toHaveLength(0);
  });

  /**
   * The badge's pace comes from the block the plan was written about, not the run's
   * average. This session's average is 4:53 over 12 km and the plan's 4:40–4:45 band
   * covers 83% of it, which is under the coverage the average path needs — so the old
   * badge had nothing to say about a session that was run exactly as asked.
   */
  describe('block-aligned pace', () => {
    const blockRun = (over: Record<string, unknown> = {}) => run('act-block', FAST, 293, {
      distance: 12000,
      duration: 3510,
      moving_duration: 3510,
      ...over,
    });

    it('grades the block from the laps instead of refusing the average', async () => {
      stubClub({ shared: [{
        week_start_date: '2026-09-06',
        parsed_workouts: { workouts: [warmupThenBlock(3)] },
        created_at: '2026-09-05T00:00:00Z',
      }] });

      const out = await load([blockRun({ laps: warmupThenBlockLaps })]);
      // Everything asked for, over the stretch it was asked over: a full score, and
      // the pace direction rather than a withheld one.
      expect(out.get('act-block')).toMatchObject({
        status: 'graded', score: 100, direction: 'on_target',
      });
    });

    // Strava's stored laps carry `moving_time`; read as Garmin's `duration` they are
    // all zero-length, and the block grading silently falls back to the average.
    it('reads Strava-shaped laps too', async () => {
      stubClub({ shared: [{
        week_start_date: '2026-09-06',
        parsed_workouts: { workouts: [warmupThenBlock(3)] },
        created_at: '2026-09-05T00:00:00Z',
      }] });

      const out = await load([blockRun({
        laps: warmupThenBlockLaps.map((l, i) => ({
          split: i + 1, distance: l.distance, moving_time: l.duration, elapsed_time: l.duration,
        })),
      })]);
      expect(out.get('act-block')).toMatchObject({ status: 'graded', direction: 'on_target' });
    });

    /**
     * A run synced before laps were stored gets NO badge, and that is the design.
     *
     * There is no block to grade and no rep to read, so the only metric left is
     * distance — which anyone who finished the session covered. Scoring that would
     * put a confident high accuracy on a session whose pace nobody checked, on the
     * app's landing page. The plan is still there on the run's own detail, which can
     * fetch the laps this loader is not allowed to.
     */
    it('emits nothing at all when the row has no laps to grade the block from', async () => {
      stubClub({ shared: [{
        week_start_date: '2026-09-06',
        parsed_workouts: { workouts: [warmupThenBlock(3)] },
        created_at: '2026-09-05T00:00:00Z',
      }] });

      const out = await load([blockRun()]);
      expect(out.has('act-block')).toBe(false);
    });
  });

  /**
   * When the run came off a structured workout, the badge stops searching the distance
   * axis for the block and reads the step each lap says it was.
   *
   * The case pinned here is the one the search gets WRONG, not merely approximates:
   * this athlete ran a workout of her own — one open 22 km step, with the target in its
   * note — while the club plan for the day is a 2 km warm-up plus a 20 km block. Every
   * lap index still lands inside the plan's step count, so nothing looks amiss; the
   * search lays the plan's blocks over her run and reports the wrong band.
   *
   * The production row this is built from had her own band 5 s/km off the plan's, which
   * the ±10 s/km tolerance now absorbs; her target here is moved out to 4:15–4:25 so the
   * two bands genuinely disagree. Nothing else about the shape changed.
   */
  describe('the watch\'s own step list', () => {
    const ownWorkout = {
      name: 'EZ + intervals',
      createdAt: '2026-09-08T19:00:00.0',
      steps: [
        { stepIndex: 0, intensity: 'ACTIVE', durationType: 'OPEN', notes: '22km - 4:15-4:25' },
        { stepIndex: 1, intensity: 'ACTIVE', durationType: 'TIME', durationSec: 15 },
        { stepIndex: 2, intensity: 'RECOVERY', durationType: 'TIME', durationSec: 45 },
        {
          stepIndex: 3, intensity: null, durationType: 'REPEAT_UNTIL_STEPS_CMPLT',
          repeatFrom: 1, iterations: 8,
        },
      ],
    };
    /** 22 km at 4:22 stamped step 0, then eight strides. */
    const ownLaps = [
      ...Array.from({ length: 22 }, () => ({
        distance: 1000, duration: 262, averagePace: 262, averageHR: null, maxHR: null,
        wktStepIndex: 0,
      })),
      ...Array.from({ length: 8 }, () => [
        { distance: 73, duration: 15, averagePace: 205, averageHR: null, maxHR: null, wktStepIndex: 1 },
        { distance: 70, duration: 45, averagePace: 642, averageHR: null, maxHR: null, wktStepIndex: 2 },
      ]).flat(),
    ];

    const stubWithWorkout = (workout: unknown) => {
      stubClub({ shared: [{
        week_start_date: '2026-09-06',
        parsed_workouts: { workouts: [warmupThenBlock(3)] },
        created_at: '2026-09-05T00:00:00Z',
      }] });
      const club = respond;
      respond = (op) => op.table === 'athlete_activities'
        ? { data: [{ id: 'act-own', executed_workout: workout }], error: null }
        : club(op);
    };

    const ownRun = () => run('act-own', FAST, 262, {
      distance: 22000, duration: 5764, moving_duration: 5764, laps: ownLaps,
    });

    /**
     * The direction is what separates the two paths here, and it separates them
     * cleanly: she ran 22 km of a 12 km plan, so the distance is off either way.
     * Graded against her own step she held the pace, leaving distance as the only
     * miss — `too_long`. Graded against the plan's block she is 8 s/km outside a band
     * she never agreed to, and pace outranks distance for the direction — `too_fast`.
     */
    it('grades the step the watch ran, not the block the plan expected', async () => {
      stubWithWorkout(ownWorkout);
      const out = await load([ownRun()]);
      // 4:22 against the 4:15–4:25 she wrote herself, in the step's own note.
      expect(out.get('act-own')?.direction).toBe('too_long');
    });

    it('falls back to the search when the run was not driven by a workout', async () => {
      stubWithWorkout(null);
      const out = await load([ownRun()]);
      // The plan's 4:40–4:45 block, searched for inside a 22 km run at 4:22 — the
      // wrong band, because it is a workout she did not run.
      expect(out.get('act-own')?.direction).toBe('too_fast');
    });

    // Migration 095 is applied by hand, so the column may simply not be there yet.
    // The badge must be the one the feed shipped without it, not no badge at all.
    it('falls back to the search when the column is unmigrated', async () => {
      stubClub({ shared: [{
        week_start_date: '2026-09-06',
        parsed_workouts: { workouts: [warmupThenBlock(3)] },
        created_at: '2026-09-05T00:00:00Z',
      }] });
      const club = respond;
      respond = (op) => op.table === 'athlete_activities'
        ? { data: null, error: { message: 'column "executed_workout" does not exist' } }
        : club(op);

      const out = await load([ownRun()]);
      expect(out.get('act-own')?.direction).toBe('too_fast');
    });
  });

  // Ran 14 km of a 10 km plan, at the pace asked for. Not a failure, and not a
  // pass either — the ring says which way it went rather than averaging the two
  // into a number with no direction attached.
  it('reports running further than asked as its own direction', async () => {
    stubClub();
    const out = await load([
      run('act-long', FAST, 282, { distance: 14000, duration: 3948, moving_duration: 3948 }),
    ]);
    expect(out.get('act-long')).toMatchObject({ status: 'graded', direction: 'too_long' });
    expect(out.get('act-long')!.score!).toBeLessThan(100);
  });

  // The feed is the app's landing page: a plan read that fails must cost it the
  // badge and nothing else.
  it('returns an empty map rather than throwing when a query fails', async () => {
    respond = (op) => op.table === 'weekly_plans'
      ? { data: null, error: { message: 'boom' } }
      : { data: [], error: null };
    await expect(load([run('act-fast', FAST, 282)]))
      .resolves.toEqual(new Map());
  });

  it("returns an empty map when the club has no plans for the page's weeks", async () => {
    stubClub({ shared: [], indiv: [] });
    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.size).toBe(0);
  });

  it('asks for exactly the weeks the page spans, once each', async () => {
    stubClub();
    await load([
      run('a', FAST, 282, { start_time: '2026-09-09T06:00:00Z' }),
      run('b', FAST, 282, { start_time: '2026-09-10T06:00:00Z' }), // same week
      run('c', FAST, 282, { start_time: '2026-09-16T06:00:00Z' }), // next week
    ]);
    const plans = ops.filter(o => o.table === 'weekly_plans');
    for (const op of plans) {
      const weeks = op.calls.find(([m, a]) => m === 'in' && a[0] === 'week_start_date')?.[1][1];
      expect(weeks).toEqual(['2026-09-06', '2026-09-13']);
    }
  });

  // Found on the live data: the only plan for the current week was a `draft`, and
  // it badged 11 of the newest 30 runs — 4 of them a red "off plan" for a week the
  // coach was still editing and nobody had been asked to run.
  it('reads only a published plan, never a draft', async () => {
    stubClub();
    await load([run('a', FAST, 282)]);
    const plans = ops.filter(o => o.table === 'weekly_plans');
    expect(plans).toHaveLength(2);
    // The club's: by the query. The runner's own are read with the drafts (a race that staff wrote is always one).
    const club = plans.filter((op) => op.calls.some(([m]) => m === 'is'));
    expect(club.length).toBeGreaterThan(0);
    for (const op of club) expect(op.calls.find(([m, a]) => m === 'in' && a[0] === 'status')?.[1][1]).toEqual(['pushed', 'partial']);
    const draft = { week_start_date: '2026-09-06', athlete_id: FAST, status: 'draft', parsed_workouts: { workouts: [steadyRun(3)] }, created_at: '2026-09-06T00:00:00Z' };
    // Only a sent row counts: one with no status is not known to be sent.
    for (const status of ['draft', null]) {
      stubClub({ shared: [], indiv: [{ ...draft, status }] });
      expect((await load([run('a', FAST, 282)])).size).toBe(0);
    }
  });

  it('a race that staff wrote is what the run of its day is graded by, and only for that runner', async () => {
    const race = { ...steadyRun(3), name: 'race', distanceMinKm: 21, distanceMaxKm: 21, steps: [{ ...steadyRun(3).steps[0], durationValue: 21000 }] };
    const row = (blob: Record<string, unknown>) => ({ week_start_date: '2026-09-06', athlete_id: FAST, status: 'draft', created_at: '2026-09-06T00:00:00Z', parsed_workouts: { manual: true, workouts: [race], ...blob } });
    const both = [run('mine', FAST, 282, { distance: 21000, duration: 5922, moving_duration: 5922 }), run('other', SLOW, 322)];
    stubClub({ indiv: [row({ personalDays: [3] })] });
    const out = await load(both);
    expect(out.get('mine')).toMatchObject({ score: 100, direction: 'on_target' });
    expect(out.get('other')).toMatchObject({ score: 100 });
    // One that does not say its day is a draft like any other.
    stubClub({ indiv: [row({})] });
    expect((await load(both)).get('mine')).toMatchObject({ direction: 'too_long' });
    // With no club week at all, the race alone.
    stubClub({ shared: [], indiv: [row({ personalDays: [3] })] });
    expect((await load(both)).get('mine')).toMatchObject({ score: 100 });
  });

  it("scopes the plan reads to the page's athletes", async () => {
    stubClub();
    await load([run('a', FAST, 282), run('b', FAST, 282)]);
    const athletes = ops.find(o => o.table === 'athletes')!;
    expect(argOf(athletes, 'in')?.[1]).toEqual([FAST]);
  });

  // ── Whose score is it ────────────────────────────────────────────────────
  // An accuracy percentage is a score on a named person, so it is graded FOR the
  // viewer rather than graded once and hidden at render time. The difference is
  // that a teammate's number never enters the response to leak from.

  it('grades a member their own run and says nothing about a teammate\'s', async () => {
    stubClub();
    const out = await load(
      [run('mine', FAST, 282), run('theirs', SLOW, 282)],
      { athleteId: FAST, isStaff: false },
    );
    expect(out.get('mine')).toMatchObject({ status: 'graded' });
    expect(out.has('theirs')).toBe(false);
  });

  it('grades the whole page for staff', async () => {
    stubClub();
    const out = await load([run('mine', FAST, 282), run('theirs', SLOW, 282)], STAFF);
    expect([...out.keys()].sort()).toEqual(['mine', 'theirs']);
  });

  it('reads nothing at all for a signed-out viewer', async () => {
    stubClub();
    const out = await load([run('mine', FAST, 282)], { athleteId: null, isStaff: false });
    expect(out.size).toBe(0);
    expect(ops).toHaveLength(0);
  });

  // The viewer filter is also the cheap path: a member's club page grades the two
  // runs that are theirs, not the twenty on screen.
  it('only reads laps for the runs it is going to grade', async () => {
    stubClub();
    await load(
      [run('mine', FAST, 282), run('theirs', SLOW, 282)],
      { athleteId: FAST, isStaff: false },
    );
    const laps = ops.find(o => o.table === 'athlete_activities')!;
    expect(argOf(laps, 'in')?.[1]).toEqual(['mine']);
  });
});

describe('planVerdict.plannedKm / plannedType (native short-run cap)', () => {
  it('a graded verdict names the planned distance and type of the workout it was graded against', async () => {
    stubClub();
    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.get('act-fast')).toMatchObject({ status: 'graded', plannedKm: 10, plannedType: 'easy' });
  });

  it('follows the individual plan when that is what graded the run', async () => {
    stubClub({
      indiv: [{
        athlete_id: FAST,
        week_start_date: '2026-09-06',
        parsed_workouts: { workouts: [{ ...steadyRun(3), name: 'ריצה ארוכה', distanceMinKm: 22, distanceMaxKm: 22,
          steps: [{ ...steadyRun(3).steps[0], durationValue: 22000 }] }] },
        created_at: '2026-09-05T00:00:00Z',
      }],
    });
    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.get('act-fast')).toMatchObject({ workoutName: 'ריצה ארוכה', plannedKm: 22, plannedType: 'long_run' });
  });

  it('plannedFacts: km to one decimal, the classifyWorkout type, null distance when there is none', () => {
    expect(plannedFacts({ ...steadyRun(3), distanceMinKm: 12.34, distanceMaxKm: 12.34, steps: [{ ...steadyRun(3).steps[0], durationValue: 12340 }] } as never))
      .toEqual({ plannedKm: 12.3, plannedType: 'easy' });
    expect(plannedFacts({ ...steadyRun(3), name: 'tempo', distanceMinKm: undefined, distanceMaxKm: undefined, steps: [] } as never))
      .toEqual({ plannedKm: null, plannedType: 'tempo' });
  });

  it('plannedFacts never throws on a malformed workout', () => {
    expect(() => plannedFacts({} as never)).not.toThrow();
    expect(plannedFacts({} as never)).toEqual({ plannedKm: null, plannedType: null });
  });
});

describe('planVerdict.mainBlock (native main-block length)', () => {
  const sharedPlan = (workout: unknown) => stubClub({ shared: [{
    week_start_date: '2026-09-06',
    parsed_workouts: { workouts: [workout] },
    created_at: '2026-09-05T00:00:00Z',
  }] });
  const tempoRun = (id: string, distance: number, over: Record<string, unknown> = {}) => run(id, FAST, 293, {
    distance, duration: Math.round(distance * 0.2925), moving_duration: Math.round(distance * 0.2925), ...over,
  });

  it('2 km warm-up + 10 km tempo → { plannedKm: 10, ranKm: 10 }, never the 12 km of the whole run', async () => {
    sharedPlan(warmupThenBlock(3));
    const out = await load([tempoRun('act-block', 12000, { laps: warmupThenBlockLaps })]);
    expect(out.get('act-block')).toMatchObject({ status: 'graded', plannedKm: 12, mainBlock: { plannedKm: 10, ranKm: 10 } });
  });

  it('a tempo cut short at 6 of 10 km (the watch\'s steps) → ranKm 6, plannedKm still the 10 asked for', async () => {
    sharedPlan(warmupThenBlock(3));
    const workout = {
      name: 'חימום + 10 ק״מ בקצב',
      createdAt: '2026-09-08T19:00:00.0',
      steps: [
        { stepIndex: 0, intensity: 'WARMUP', durationType: 'DISTANCE', distanceM: 2000, paceMin: 330, paceMax: 360 },
        { stepIndex: 1, intensity: 'ACTIVE', durationType: 'DISTANCE', distanceM: 10000, paceMin: 280, paceMax: 285 },
      ],
    };
    const club = respond;
    respond = (op) => op.table === 'athlete_activities'
      ? { data: [{ id: 'act-short', executed_workout: workout }], error: null }
      : club(op);
    const laps = [
      ...Array.from({ length: 2 }, () => ({ distance: 1000, duration: 345, averagePace: 345, wktStepIndex: 0 })),
      ...Array.from({ length: 6 }, () => ({ distance: 1000, duration: 282, averagePace: 282, wktStepIndex: 1 })),
    ];
    const out = await load([tempoRun('act-short', 8000, { laps })]);
    expect(out.get('act-short')?.mainBlock).toEqual({ plannedKm: 10, ranKm: 6 });
  });

  it('a main block written in time → plannedKm null (an estimate is not the coach\'s km), ranKm still the run', async () => {
    sharedPlan({
      ...warmupThenBlock(3),
      name: 'חימום + 40 דק׳ טמפו',
      steps: [
        warmupThenBlock(3).steps[0],
        { ...warmupThenBlock(3).steps[1], durationType: 'time' as const, durationValue: 2400 },
      ],
    });
    const laps = [
      ...Array.from({ length: 2 }, () => ({ distance: 1000, duration: 345 })),
      ...Array.from({ length: 8 }, () => ({ distance: 1000, duration: 282 })),
      { distance: 500, duration: 141 },
    ];
    const out = await load([tempoRun('act-timed', 10500, { laps })]);
    const mb = out.get('act-timed')?.mainBlock;
    expect(mb?.plannedKm).toBeNull();
    expect(mb?.ranKm).toBeGreaterThan(8);
  });

  it('a one-step plan (an easy run) has no main block → null', async () => {
    stubClub();
    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.get('act-fast')).toMatchObject({ status: 'graded', mainBlock: null });
  });

  it('mainBlockFacts never throws on malformed input', () => {
    expect(() => mainBlockFacts({} as never, {} as never, {} as never, {} as never)).not.toThrow();
    expect(mainBlockFacts({} as never, {} as never, {} as never, {} as never)).toBeNull();
  });

  it('mainBlockFacts is null when neither the watch nor the laps could place a block', () => {
    expect(mainBlockFacts(warmupThenBlock(3) as never, {} as never, null, null)).toBeNull();
  });
});

describe('planVerdict.reps / blockPaceSec / targetPaceSec (native "8/8 · 4:14 מול 4:15")', () => {
  const sharedPlan = (workout: unknown) => stubClub({ shared: [{
    week_start_date: '2026-09-06',
    parsed_workouts: { workouts: [workout] },
    created_at: '2026-09-05T00:00:00Z',
  }] });
  /** 2 km warm-up, then `reps` × (`repM` at 4:10–4:20, 400 m jog). */
  const repSession = (reps: number, repM: number) => ({
    dayOfWeek: 3,
    name: `${reps}×${repM}`,
    distanceMinKm: 2 + (reps * (repM + 400)) / 1000,
    distanceMaxKm: 2 + (reps * (repM + 400)) / 1000,
    steps: [
      {
        order: 1, type: 'warmup' as const, durationType: 'distance' as const, durationValue: 2000,
        targetType: 'pace' as const, targetPaceMinPerKm: 330, targetPaceMaxPerKm: 360,
      },
      {
        order: 2, type: 'active' as const, durationType: 'open' as const, repeatCount: reps,
        repeatSteps: [
          {
            order: 1, type: 'interval' as const, durationType: 'distance' as const, durationValue: repM,
            targetType: 'pace' as const, targetPaceMinPerKm: 250, targetPaceMaxPerKm: 260,
          },
          { order: 2, type: 'recovery' as const, durationType: 'distance' as const, durationValue: 400 },
        ],
      },
    ],
  });
  /** The laps for that session: the warm-up, then one per rep at the paces given, a 400 m jog at 6:40 after each. */
  const repLaps = (repM: number, paces: number[], stamp = false) => [
    // One 2 km warm-up lap, as the plan wrote it: split in two, a 2 km rep is the closer fit
    // for the warm-up's own 2 km requirement and the rep count would lose a rep to it.
    { distance: 2000, duration: 690, averagePace: 345, ...(stamp ? { wktStepIndex: 0 } : {}) },
    ...paces.flatMap(p => [
      { distance: repM, duration: Math.round((p * repM) / 1000), averagePace: p, ...(stamp ? { wktStepIndex: 1 } : {}) },
      { distance: 400, duration: 160, averagePace: 400, ...(stamp ? { wktStepIndex: 2 } : {}) },
    ]),
  ];
  const repRun = (id: string, laps: Array<{ distance: number; duration: number }>) => {
    const distance = laps.reduce((n, l) => n + l.distance, 0);
    const duration = laps.reduce((n, l) => n + l.duration, 0);
    return run(id, FAST, Math.round(duration / (distance / 1000)), { distance, duration, moving_duration: duration, laps });
  };

  it('8×1 km all inside the band, no watch workout → reps 8/8 from the rep count, 4:14 against 4:15', async () => {
    // 1 km reps are too short to be a searched block, so this is the order-free rep count alone.
    sharedPlan(repSession(8, 1000));
    const out = await load([repRun('act-reps', repLaps(1000, Array(8).fill(254)))]);
    expect(out.get('act-reps')).toMatchObject({
      status: 'graded', reps: { inBand: 8, total: 8 }, blockPaceSec: 254, targetPaceSec: 255,
    });
  });

  it('4×2 km with one rep off the band → reps 3/4; pace is the mean of the reps, target the band\'s middle', async () => {
    // 2 km reps ARE blocks: the dominant searched block is one rep, so the reps come off the
    // rep count in that block's band and the pace is over every rep, not that one.
    sharedPlan(repSession(4, 2000));
    const out = await load([repRun('act-2k', repLaps(2000, [254, 254, 280, 254]))]);
    expect(out.get('act-2k')).toMatchObject({ reps: { inBand: 3, total: 4 }, blockPaceSec: 261, targetPaceSec: 255 });
  });

  it('a watch-driven 8×1 km → the watch step\'s own repeats: 6 of 8 in band, pace over all eight', async () => {
    sharedPlan(repSession(8, 1000));
    const workout = {
      name: '8×1000',
      createdAt: '2026-09-08T19:00:00.0',
      steps: [
        { stepIndex: 0, intensity: 'WARMUP', durationType: 'DISTANCE', distanceM: 2000, paceMin: 330, paceMax: 360 },
        { stepIndex: 1, intensity: 'INTERVAL', durationType: 'DISTANCE', distanceM: 1000, paceMin: 250, paceMax: 260 },
        { stepIndex: 2, intensity: 'RECOVERY', durationType: 'DISTANCE', distanceM: 400 },
        { stepIndex: 3, intensity: null, durationType: 'REPEAT_UNTIL_STEPS_CMPLT', repeatFrom: 1, iterations: 8 },
      ],
    };
    const club = respond;
    respond = (op) => op.table === 'athlete_activities'
      ? { data: [{ id: 'act-watch', executed_workout: workout }], error: null }
      : club(op);
    const out = await load([repRun('act-watch', repLaps(1000, [254, 254, 254, 280, 254, 254, 280, 254], true))]);
    // (6 × 254 + 2 × 280) / 8 = 260.5 s/km over 8 km, by the watch step's own distance and time.
    expect(out.get('act-watch')).toMatchObject({ reps: { inBand: 6, total: 8 }, targetPaceSec: 255 });
    expect(out.get('act-watch')?.blockPaceSec).toBeGreaterThanOrEqual(260);
    expect(out.get('act-watch')?.blockPaceSec).toBeLessThanOrEqual(261);
  });

  it('a warm-up + 10 km tempo (one block, no repeats) → reps null, the block\'s pace and target', async () => {
    sharedPlan(warmupThenBlock(3));
    const out = await load([run('act-tempo', FAST, 293, {
      distance: 12000, duration: 3510, moving_duration: 3510, laps: warmupThenBlockLaps,
    })]);
    // 4:40–4:45 → 282.5, rounded.
    expect(out.get('act-tempo')).toMatchObject({ reps: null, blockPaceSec: 282, targetPaceSec: 283 });
  });

  it('a run with no laps and no watch workout → all three null, the verdict still there', async () => {
    stubClub();
    const out = await load([run('act-fast', FAST, 282)]);
    expect(out.get('act-fast')).toMatchObject({ status: 'graded', reps: null, blockPaceSec: null, targetPaceSec: null });
  });

  it('mainBlockPaceFacts never throws, and says nothing with nothing to read', () => {
    const none = { reps: null, blockPaceSec: null, targetPaceSec: null };
    expect(mainBlockPaceFacts(null, null, null)).toEqual(none);
    expect(() => mainBlockPaceFacts({} as never, {} as never, {} as never)).not.toThrow();
    expect(mainBlockPaceFacts({} as never, {} as never, {} as never)).toEqual(none);
  });

  it('mainBlockPaceFacts: a warm-up repeat never counts as the reps; a one-off step has no reps', () => {
    const req = (over: Record<string, unknown>) => ({
      label: 'x', matchBy: 'distance', distanceM: 400, paceMin: 240, paceMax: 250, needed: 6,
      attempted: 6, found: 5, paces: [244, 244, 244, 244, 244, 262], verifiable: true, ...over,
    });
    const efforts = (requirements: unknown[]) => ({ verdict: 'partial', requirements } as never);
    expect(mainBlockPaceFacts(null, null, efforts([req({ stepType: 'warmup' })])).reps).toBeNull();
    expect(mainBlockPaceFacts(null, null, efforts([req({ needed: 1 })])).reps).toBeNull();
    expect(mainBlockPaceFacts(null, null, efforts([req({ verifiable: false })])).reps).toBeNull();
    expect(mainBlockPaceFacts(null, null, efforts([req({})]))).toEqual({
      reps: { inBand: 5, total: 6 }, blockPaceSec: 247, targetPaceSec: 245,
    });
  });
});

describe('which lane, which slot, which runs', () => {
  type Answer = ReturnType<typeof respond>;
  /** stubClub, with some tables answered differently. A handler may throw: a failed read. */
  const stubWith = (
    over: Record<string, (op: Op) => Answer>,
    club: Parameters<typeof stubClub>[0] = {},
  ) => {
    stubClub(club);
    const base = respond;
    respond = (op) => (over[op.table] ?? base)(op);
  };
  const rowsOf = (...data: unknown[]) => (): Answer => ({ data, error: null });
  const boom = (): Answer => { throw new Error('network down'); };
  const match = (over: Record<string, unknown> = {}) => ({
    activity_id: 'act', workout_key: 'day-3-part-1', group_number: 1,
    ran_lane: null, resolved_lane: null, lane_source: null, ...over,
  });
  const laneWrites = () => ops
    .filter(o => o.table === 'activity_plan_matches' && argOf(o, 'update'))
    .map(o => ({ set: argOf(o, 'update')![0], id: argOf(o, 'eq')![1] }));
  const sharedWeek = (parsedWorkouts: unknown) => ({
    shared: [{ week_start_date: '2026-09-06', parsed_workouts: parsedWorkouts, created_at: '2026-09-05T00:00:00Z' }],
  });

  it('grades a row with no activity type as a run', async () => {
    stubClub();
    const out = await load([run('act', FAST, 282, { activity_type: null })]);
    expect(out.get('act')).toMatchObject({ status: 'graded', score: 100 });
  });

  it('grades the assigned pack when nothing else is known, and writes nothing', async () => {
    stubClub();
    const out = await load([run('act', FAST, 282)]);
    expect(out.get('act')).toMatchObject({ matchedLane: 1, laneSource: 'assigned' });
    expect(laneWrites()).toEqual([]);
  });

  it('grades the pack the runner said they ran with, and saves that lane on the match', async () => {
    stubWith({ activity_plan_matches: rowsOf(match({ ran_lane: 3 })) });
    // 5:22 is pack 3's pace; FAST is assigned to pack 1.
    const out = await load([run('act', FAST, 322)]);
    expect(out.get('act')).toMatchObject({
      score: 100, direction: 'on_target', matchedLane: 3, laneSource: 'manual',
    });
    expect(laneWrites()).toEqual([{ set: { resolved_lane: 3, lane_source: 'manual' }, id: 'act' }]);
  });

  it('reuses a lane another surface resolved from evidence, without writing it again', async () => {
    stubWith({ activity_plan_matches: rowsOf(match({ resolved_lane: 3, lane_source: 'watch' })) });
    const out = await load([run('act', FAST, 322)]);
    expect(out.get('act')).toMatchObject({ direction: 'on_target', matchedLane: 3, laneSource: 'watch' });
    expect(laneWrites()).toEqual([]);
  });

  it('grades the pack a leader marked the runner present with that day', async () => {
    stubWith({ pack_attendance: rowsOf({ athlete_id: FAST, session_date: '2026-09-09', pack_id: 'g3' }) });
    const out = await load([run('act', FAST, 322)]);
    expect(out.get('act')).toMatchObject({ direction: 'on_target', matchedLane: 3, laneSource: 'attendance' });
  });

  it('falls back to the assigned pack when the ran-with pack has no workout in the plan', async () => {
    stubWith(
      { activity_plan_matches: rowsOf(match({ ran_lane: 3 })) },
      sharedWeek({ group1: { workouts: [steadyRun(3)] } }),
    );
    const out = await load([run('act', FAST, 282)]);
    // The source must not stay "manual": pack 3 is not what this was graded on.
    expect(out.get('act')).toMatchObject({ score: 100, matchedLane: 1, laneSource: 'assigned' });
  });

  it('grades a session run a day early against the slot it was matched to', async () => {
    stubWith(
      { activity_plan_matches: rowsOf(match({ workout_key: 'day-4-part-1' })) },
      sharedWeek({ workouts: [
        { ...steadyRun(3), name: 'Wednesday' },
        { ...steadyRun(4), name: 'Thursday' },
      ] }),
    );
    const out = await load([run('act', FAST, 282)]);
    expect(out.get('act')).toMatchObject({ workoutName: 'Thursday', score: 100 });
  });

  it('a failed match read is no score: the run may belong to another day\'s workout', async () => {
    stubWith({ activity_plan_matches: boom });
    expect((await load([run('act', FAST, 282)])).size).toBe(0);
  });

  describe('a cool-down saved as its own run', () => {
    const session = run('session', FAST, 282);
    // 3 km starting 20 minutes after the 47-minute session ended.
    const cooldown = run('cooldown', FAST, 282, {
      start_time: '2026-09-09T07:07:00Z', distance: 3000, duration: 846, moving_duration: 846,
    });

    it('is not graded, and the session beside it is', async () => {
      // Only the satellite read filters with `or`; the other one is the step lists.
      stubWith({ athlete_activities: op => ({ data: argOf(op, 'or') ? [session, cooldown] : [], error: null }) });
      const out = await load([session, cooldown]);
      expect([...out.keys()]).toEqual(['session']);
    });

    it('is graded like any run when the satellite read fails, and the page keeps its rings', async () => {
      stubWith({ athlete_activities: op => (argOf(op, 'or') ? boom() : { data: [], error: null }) });
      const out = await load([session, cooldown]);
      expect(out.get('session')).toMatchObject({ score: 100 });
      expect(out.get('cooldown')).toMatchObject({ direction: 'too_short' });
    });
  });

  it('skips a run in a week with no plan and still grades the rest of the page', async () => {
    stubClub();
    const out = await load([
      run('no-plan', FAST, 282, { start_time: '2026-09-16T06:00:00Z' }),
      run('act', FAST, 282),
    ]);
    expect([...out.keys()]).toEqual(['act']);
  });

  it('skips a day the plan does not cover and still grades the rest of the page', async () => {
    stubClub();
    const out = await load([
      run('thursday', FAST, 282, { start_time: '2026-09-10T06:00:00Z' }),
      run('act', FAST, 282),
    ]);
    expect([...out.keys()]).toEqual(['act']);
  });

  it('grades with the pace band setting only while `pace_band_setting` is on', async () => {
    // 4:50 against 4:40–4:45: 5 s/km out, inside the club's ±10 and outside the default ±2.
    stubClub();
    expect((await load([run('act', FAST, 290)])).get('act')).toMatchObject({ direction: 'on_target' });

    stubWith({ feature_enablements: rowsOf({
      feature: 'pace_band_setting', scope_type: 'club', scope_id: '*', enabled: true,
    }) });
    expect((await load([run('act', FAST, 290)])).get('act')).toMatchObject({ direction: 'too_slow' });
  });

  it('treats a stored step list with no steps as a run with no workout', async () => {
    const row = run('act', FAST, 293, {
      distance: 12000, duration: 3510, moving_duration: 3510, laps: warmupThenBlockLaps,
    });
    const week = sharedWeek({ workouts: [warmupThenBlock(3)] });
    stubWith({ athlete_activities: rowsOf({ id: 'act', executed_workout: { name: 'x', steps: [] } }) }, week);
    const out = await load([row]);
    expect(out.get('act')).toMatchObject({ score: 100, mainBlock: { plannedKm: 10, ranKm: 10 } });
  });

  it('a main step the watch held in time has no planned km, only the km run', async () => {
    const workout = {
      name: 'tempo',
      createdAt: '2026-09-08T19:00:00.0',
      steps: [
        { stepIndex: 0, intensity: 'WARMUP', durationType: 'DISTANCE', distanceM: 2000, paceMin: 330, paceMax: 360 },
        { stepIndex: 1, intensity: 'ACTIVE', durationType: 'TIME', durationSec: 2820, paceMin: 280, paceMax: 285 },
      ],
    };
    stubWith(
      { athlete_activities: rowsOf({ id: 'act', executed_workout: workout }) },
      sharedWeek({ workouts: [warmupThenBlock(3)] }),
    );
    const laps = warmupThenBlockLaps.map((l, i) => ({ ...l, averagePace: l.duration, wktStepIndex: i < 2 ? 0 : 1 }));
    const out = await load([run('act', FAST, 293, { distance: 12000, duration: 3510, moving_duration: 3510, laps })]);
    expect(out.get('act')?.mainBlock).toEqual({ plannedKm: null, ranKm: 10 });
  });

  it('a row with no totals never throws and never earns a passing ring', async () => {
    stubClub();
    const out = await load([
      run('empty', FAST, 282, { distance: null, duration: null, moving_duration: null, average_pace: null }),
      run('act', FAST, 282),
    ]);
    expect(out.get('empty')?.score ?? 0).toBe(0);
    expect(out.get('act')).toMatchObject({ score: 100 });
  });

  it('a read that throws costs the page its rings, logged, and nothing else', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      stubWith({ weekly_plans: boom });
      await expect(load([run('act', FAST, 282)])).resolves.toEqual(new Map());
      expect(log).toHaveBeenCalledWith(expect.stringContaining('badge omitted'), expect.stringMatching(/^\w+$/));
    } finally {
      log.mockRestore();
    }
  });
});

/** Asked for one run's own page (plan-execution/run-page-score): the page's stream, and the runs it leaves unscored. */
describe('asRunPage', () => {
  const plan = (...workouts: unknown[]) => stubClub({ shared: [{
    week_start_date: '2026-09-06', parsed_workouts: { workouts }, created_at: '2026-09-05T00:00:00Z',
  }] });
  const blockRun = (over: Record<string, unknown> = {}) => run('act-page', FAST, 293, {
    distance: 12000, duration: 3510, moving_duration: 3510, laps: warmupThenBlockLaps, ...over,
  });
  /** 2 km at 5:45, then 10 km at `pace`, a sample every 10 m. */
  const streamAt = (pace: number) => {
    const d = Array.from({ length: 1201 }, (_, i) => i * 10);
    return { d, t: d.map((m) => (m <= 2000 ? m * 0.345 : 690 + (m - 2000) * (pace / 1000))) };
  };
  const page = (rows: Parameters<typeof loadFeedPlanVerdicts>[1], stream: { t: number[]; d: number[] } | null = null) =>
    loadFeedPlanVerdicts(supabase, rows, { athleteId: FAST, isStaff: false }, { stream });

  it('grades the block over the stream, as the page does, and over the laps without one', async () => {
    plan(warmupThenBlock(3));
    expect((await page([blockRun()])).get('act-page')).toMatchObject({ score: 100, direction: 'on_target' });
    const byStream = (await page([blockRun()], streamAt(320))).get('act-page');
    expect(byStream?.direction).toBe('too_slow');
    expect(byStream!.score!).toBeLessThan(100);
  });

  it('says nothing on a day with two required workouts; an optional one beside it changes nothing', async () => {
    plan(warmupThenBlock(3), { ...steadyRun(3), optional: false });
    expect((await page([blockRun()])).size).toBe(0);
    expect((await load([blockRun()])).size).toBe(1); // the card's answer is as it was
    plan({ ...warmupThenBlock(3), optional: false }, { ...steadyRun(3), optional: true });
    expect((await page([blockRun()])).size).toBe(1);
  });

  it("says nothing about a run matched to another day's workout", async () => {
    plan(warmupThenBlock(4));
    const club = respond;
    respond = (op) => (op.table === 'activity_plan_matches'
      ? { data: [{ activity_id: 'act-page', workout_key: 'day-4-part-1' }], error: null } : club(op));
    expect((await load([blockRun()])).size).toBe(1);
    expect((await page([blockRun()])).size).toBe(0);
  });

  it('says nothing about a session with a heart-rate step: the page grades that on heart rate', async () => {
    const w = warmupThenBlock(3);
    plan({ ...w, steps: [{ ...w.steps[0], targetType: 'heart_rate', targetHrMinPct: 130, targetHrMaxPct: 140 }, w.steps[1]] });
    expect((await load([blockRun()])).size).toBe(1);
    expect((await page([blockRun()])).size).toBe(0);
  });
});

/** Question 29: the run's page shows no score when the watch's workout had no paces, so the card shows none either. */
describe('a watch workout with no paces', () => {
  const step = (over: Record<string, unknown> = {}) => ({ stepIndex: 0, intensity: 'ACTIVE', durationType: 'DISTANCE', distanceM: 12000, ...over });
  const stamped = warmupThenBlockLaps.map((l) => ({ ...l, averagePace: l.duration, averageHR: null, maxHR: null, wktStepIndex: 0 }));
  const own = () => run('act-own', FAST, 293, { distance: 12000, duration: 3510, moving_duration: 3510, laps: stamped });
  const week = (workout: unknown, steps: unknown[] | null) => {
    stubClub({ shared: [{ week_start_date: '2026-09-06', parsed_workouts: { workouts: [workout] }, created_at: '2026-09-05T00:00:00Z' }] });
    const club = respond;
    respond = (op) => (op.table === 'athlete_activities'
      ? { data: steps ? [{ id: 'act-own', executed_workout: { name: 'x', steps } }] : [], error: null } : club(op));
  };
  const card = async () => (await load([own()])).get('act-own');

  it('no score, and nothing said of its pace; the facts of the plan stay', async () => {
    week(warmupThenBlock(3), [step()]);
    expect(await card()).toMatchObject({
      status: 'ungraded', score: null, direction: 'unknown', noPaceTargets: true, reps: null, blockPaceSec: null, targetPaceSec: null,
      plannedKm: 12, mainBlock: { plannedKm: 10 },
    });
  });
  it('the runner sees the same as staff', async () => {
    week(warmupThenBlock(3), [step()]);
    expect((await load([own()], { athleteId: FAST, isStaff: false })).get('act-own')?.score).toBeNull();
  });
  it.each<[string, Record<string, unknown>]>([
    ['as a target', { paceMin: 280, paceMax: 285 }],
    ["only in the step's text, as the club's week is sent", { notes: '4:40-4:45' }],
  ])('one step with a pace, %s: the score stays', async (_how, over) => {
    week(warmupThenBlock(3), [step({ distanceM: 2000 }), step({ stepIndex: 1, distanceM: 10000, ...over })]);
    const v = await card();
    expect(v?.score).toEqual(expect.any(Number));
    expect(v).not.toHaveProperty('noPaceTargets');
  });
  it('no steps stored: nothing is known of their paces, and the score stays', async () => {
    week(warmupThenBlock(3), null);
    expect((await card())?.score).toBe(100);
  });
  it('a plan with no pace is judged by its distance, as before', async () => {
    const w = warmupThenBlock(3);
    const plain = { ...w, steps: w.steps.map(({ targetPaceMinPerKm: _a, targetPaceMaxPerKm: _b, ...s }) => ({ ...s, targetType: 'no_target' as const })) };
    week(plain, null);
    const without = await card();
    week(plain, [step()]);
    expect((await card())?.score ?? null).toBe(without?.score ?? null);
    expect(await card()).not.toHaveProperty('noPaceTargets');
  });
});
