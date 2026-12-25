import { describe, expect, it, vi, beforeEach } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

/**
 * `GET /api/academy/segments?verdict=1` — "did this run match the plan", for one
 * run, on the activity detail every athlete already opens.
 *
 * The three things here that a refactor could break invisibly:
 *  - **Who may read the verdict.** It is self-or-staff, enforced by omission: anyone
 *    else gets a 200 with `verdict: null` and none of the working behind it (blocks,
 *    reps, watch steps). A 403 would take the chart's bands down with the score; a
 *    leak would look fine on screen.
 *  - **Which run gets graded.** The detail page asks about the run on screen;
 *    "closest to planned distance" would happily grade the other one that day.
 *  - **That a ride is never graded against a running plan.**
 */

const resolveVerifiedCaller = vi.fn();
const mayActFor = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
  mayActFor: (caller: unknown, id: string) => mayActFor(caller, id),
}));

// ROLE-AUDIT S3: which of the named athletes are academy trainees this caller does not coach.
const notYours = vi.fn(async (_c: unknown, _ids: string[]) => [] as string[]);
vi.mock('@/lib/academy/pairing-server', () => ({
  academyTraineesNotYours: (c: unknown, ids: string[]) => notYours(c, ids),
}));

vi.mock('@/lib/academy/settings-server', () => ({
  loadAcademySettings: () => Promise.resolve(DEFAULT_ACADEMY_SETTINGS),
}));

type Op = { table: string; calls: Array<[string, unknown[]]> };
let ops: Op[] = [];
let respond: (op: Op) => { data: unknown[] | null; error: unknown } = () => ({ data: [], error: null });

function chainFor(record: Op): unknown {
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

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const record: Op = { table, calls: [] };
      ops.push(record);
      return chainFor(record);
    },
  }),
}));

const { GET } = await import('@/app/api/academy/segments/route');

const ATHLETE = 'aaaaaaaa-0000-0000-0000-000000000001';
const DATE = '2026-09-09'; // Wednesday of the plan week starting 2026-09-06

/** 6×400 at 3:20–3:25 with 200 m jogs — a session with reps to look for. */
const intervals = {
  dayOfWeek: 3,
  name: '6x400',
  distanceMinKm: 3.6,
  distanceMaxKm: 3.6,
  steps: [{
    order: 1,
    type: 'interval',
    durationType: 'open',
    targetType: 'no_target',
    repeatCount: 6,
    repeatSteps: [
      { order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', targetPaceMinPerKm: 200, targetPaceMaxPerKm: 205 },
      { order: 2, type: 'recovery', durationType: 'distance', durationValue: 200, targetType: 'no_target' },
    ],
  }],
};

/** All six reps run at 3:22, each followed by a jog — the watch's own laps. */
const laps = Array.from({ length: 6 }, () => [
  { distance: 400, duration: 81, averagePace: 202 },
  { distance: 200, duration: 84, averagePace: 420 },
]).flat();

const theRun = {
  id: 'act-session',
  garmin_activity_id: 1,
  start_time: `${DATE}T06:00:00Z`,
  distance: 6000,
  duration: 1800,
  moving_duration: 1800,
  average_pace: 300,
  activity_type: 'running',
  laps,
};

/** A second, longer run the same day — what "closest to planned" would pick. */
const theOtherRun = { ...theRun, id: 'act-easy', distance: 3600, laps: [] };

function stub(activities: unknown[] = [theRun, theOtherRun]) {
  respond = (op) => {
    if (op.table === 'weekly_plans') {
      const isShared = op.calls.some(([m, a]) => m === 'eq' && a[0] === 'coach_id');
      return {
        data: isShared
          ? [{ week_start_date: '2026-09-06', parsed_workouts: { workouts: [intervals] }, created_at: '2026-09-05T00:00:00Z' }]
          : [],
        error: null,
      };
    }
    if (op.table === 'athletes') return { data: [{ group_id: 'g1' }], error: null };
    if (op.table === 'groups') return { data: [{ name: 'Group A - SUB 2:30' }], error: null };
    if (op.table === 'athlete_activities') return { data: activities, error: null };
    return { data: [], error: null };
  };
}

const call = (query: string) =>
  GET(new Request(`https://x/api/academy/segments?${query}`));

beforeEach(() => {
  ops = [];
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ATHLETE, isStaff: false } });
  mayActFor.mockReturnValue(true);
  notYours.mockReset();
  notYours.mockResolvedValue([]);
  stub();
});

describe('GET /api/academy/segments?verdict=1', () => {
  it('grades the run the caller named, not the closest to planned distance', async () => {
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
    expect(body.verdict).toMatchObject({ activityId: 'act-session', workoutName: '6x400' });
    expect(body.efforts).toMatchObject({ verdict: 'confirmed', neededTotal: 6, foundTotal: 6 });
  });

  it('the run\'s stored match not read: an error, never a grade against another workout', async () => {
    const base = respond;
    respond = (op) => (op.table === 'activity_plan_matches' ? { data: null, error: { code: '57014', message: 'timeout' } } : base(op));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const res = await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`);
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('verdict');
  });

  it('gives the athlete their own rep paces', async () => {
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
    expect(body.efforts.requirements[0].paces).toEqual([202, 202, 202, 202, 202, 202]);
  });

  // A teammate gets the plan, never the score. The verdict carries an accuracy
  // PERCENTAGE — a number on a named person, comparable at a glance — so unlike a
  // band on a chart it is not club training content.
  //
  // Answered as `verdict: null` rather than 403 on purpose: the activity detail
  // asks for the bands and the verdict together, and refusing the request would
  // take the chart overlay down with the score. `null` is a state this caller
  // already renders, because it is what a day with no plan returns.
  it('gives a teammate the bands but no verdict', async () => {
    mayActFor.mockReturnValue(false);
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`)).json();
    expect(Array.isArray(body.bands)).toBe(true);
    expect(body.verdict).toBeNull();
    // And nothing about the run itself came back — not the reps, not the efforts.
    expect(body.efforts).toBeUndefined();
  });

  // ROLE-AUDIT S3: staff is not enough for an academy trainee. A club coach, or an academy
  // coach the trainee is not paired with, gets what a teammate gets.
  it('gives a coach who does not coach this trainee the bands but no verdict', async () => {
    const COACH = 'cccccccc-0000-0000-0000-000000000009';
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: COACH, isStaff: true } });
    notYours.mockResolvedValue([ATHLETE]);
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`)).json();
    expect(notYours).toHaveBeenCalledWith(expect.objectContaining({ athleteId: COACH }), [ATHLETE]);
    expect(Array.isArray(body.bands)).toBe(true);
    expect(body.verdict).toBeNull();
    expect(body.efforts).toBeUndefined();
    expect(ops.some(o => o.table === 'athlete_activities')).toBe(false);
  });

  it('still gives the trainee’s own coach (or the manager) the verdict', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'coach-own', isStaff: true } });
    notYours.mockResolvedValue([]);
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
    expect(body.verdict).toMatchObject({ activityId: 'act-session' });
  });

  it('asks no pairing question when the runner reads their own run', async () => {
    await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`);
    expect(notYours).not.toHaveBeenCalled();
  });

  // ROLE-AUDIT S15: a personal plan (the athlete's own weekly_plans row, e.g. a 1:1 trainee plan) is
  // that person's own; only the club week is "club training content" a teammate may see as bands.
  describe('bands from a personal plan', () => {
    const personal = () => {
      const base = respond;
      respond = (op) => {
        if (op.table === 'weekly_plans' && op.calls.some(([m, a]) => m === 'eq' && a[0] === 'athlete_id')) {
          return { data: [{ week_start_date: '2026-09-06', parsed_workouts: { workouts: [intervals] }, created_at: '2026-09-05T00:00:00Z' }], error: null };
        }
        return base(op);
      };
    };

    it('a teammate gets bands: null and no workout name', async () => {
      personal();
      mayActFor.mockReturnValue(false);
      const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`)).json();
      expect(body.bands).toBeNull();
      expect(body.workoutName).toBeUndefined();
      expect(body.verdict).toBeNull();
    });

    it('the runner (and staff) still get the bands of their own plan', async () => {
      personal();
      const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&activityId=act-session`)).json();
      expect(Array.isArray(body.bands)).toBe(true);
      expect(body.workoutName).toBe('6x400');
    });

    it('the club week stays club content: a teammate keeps those bands', async () => {
      mayActFor.mockReturnValue(false);
      const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&activityId=act-session`)).json();
      expect(Array.isArray(body.bands)).toBe(true);
    });
  });

  // Enforced by omission, not by doing the work and dropping it: a score nobody
  // may read should not cost an activity read and a lap match either.
  it("does not touch the run when the verdict is not the caller's to read", async () => {
    mayActFor.mockReturnValue(false);
    await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`);
    expect(ops.some(o => o.table === 'athlete_activities')).toBe(false);
  });

  describe('a caller who is neither the runner nor staff: omitted, never refused', () => {
    const TEAMMATE = { athleteId: 'bbbbbbbb-0000-0000-0000-000000000002', isStaff: false };
    beforeEach(() => {
      resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: TEAMMATE });
      // The gate's own rule, so these depend on the route asking about the right person.
      mayActFor.mockImplementation((c: { athleteId: string; isStaff: boolean }, id: string) =>
        c.isStaff || c.athleteId === id);
    });

    // Exact bodies: a new field carrying the score's working has to fail here.
    it.each([
      ['for a named run', '&activityId=act-session'],
      ['for the day, no run named', ''],
    ])('verdict=1 alone %s is a 200 with only verdict: null', async (_label, extra) => {
      const res = await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1${extra}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ verdict: null });
      expect(ops.some(o => o.table === 'athlete_activities')).toBe(false);
    });

    it('bands=1&verdict=1 is a 200 with the bands payload and nothing about the run', async () => {
      const res = await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Object.keys(body).sort()).toEqual(['bands', 'continuous', 'verdict', 'workoutName']);
      expect(body.bands.length).toBeGreaterThan(0);
      expect(body.verdict).toBeNull();
    });

    it('a day with no plan is still a 200 with verdict: null', async () => {
      const base = respond;
      respond = (op) => (op.table === 'weekly_plans' ? { data: [], error: null } : base(op));
      const res = await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ verdict: null, reason: 'no planned workout for this day' });
    });

    it.each([
      ['staff', { ...TEAMMATE, isStaff: true }],
      ['the runner', { athleteId: ATHLETE, isStaff: false }],
    ])('the same request from %s does carry the verdict', async (_label, caller) => {
      resolveVerifiedCaller.mockResolvedValue({ denied: null, caller });
      const res = await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.verdict).toMatchObject({ activityId: 'act-session', status: 'graded' });
      expect(body).toHaveProperty('blocks');
      expect(body).toHaveProperty('efforts');
      expect(body).toHaveProperty('watchSteps');
    });
  });

  // The default mode returns the athlete's laps step by step and stays self-or-staff.
  it('still refuses the per-segment mode to a teammate', async () => {
    mayActFor.mockReturnValue(false);
    const res = await call(`athleteId=${ATHLETE}&date=${DATE}`);
    expect(res.status).toBe(403);
  });

  it('answers bands and verdict in one response when both are asked for', async () => {
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`)).json();
    expect(Array.isArray(body.bands)).toBe(true);
    expect(body.verdict).toBeTruthy();
    // One plan lookup for both: the activity detail's whole reason for combining.
    expect(ops.filter(o => o.table === 'athlete_activities')).toHaveLength(1);
  });

  it('leaves bands alone when only they are asked for — no lap fetch', async () => {
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1`)).json();
    expect(Array.isArray(body.bands)).toBe(true);
    expect(body.verdict).toBeUndefined();
    expect(ops.some(o => o.table === 'athlete_activities')).toBe(false);
  });

  it('will not grade a ride against a running plan', async () => {
    stub([{ ...theRun, activity_type: 'cycling' }]);
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
    expect(body.verdict).toBeNull();
    expect(body.reason).toBe('activity is not a run');
  });

  it('says there is no plan rather than inventing one', async () => {
    respond = (op) => op.table === 'weekly_plans'
      ? { data: [], error: null }
      : { data: [{ group_id: 'g1', name: 'Group A' }], error: null };
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1`)).json();
    expect(body).toEqual({ bands: null, verdict: null, reason: 'no planned workout for this day' });
  });

  it('says there is no run on the day when the athlete did not run', async () => {
    stub([]);
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1`)).json();
    expect(body.verdict).toBeNull();
    expect(body.reason).toBe('no completed activity on this day');
  });

  // Both the chart's target band and the verdict come from this one lookup, so a
  // `draft` week must reach neither: the coach is still moving days around.
  it('reads only a published plan, never a draft', async () => {
    await call(`athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1`);
    const plans = ops.filter(o => o.table === 'weekly_plans');
    expect(plans.length).toBeGreaterThan(0);
    for (const op of plans) {
      const statuses = op.calls.find(([m, a]) => m === 'in' && a[0] === 'status')?.[1][1];
      expect(statuses).toEqual(['pushed', 'partial']);
      expect(statuses).not.toContain('draft');
    }
  });

  /**
   * The pace row answers "did you hit the pace you were asked to run", and on a
   * warm-up-plus-block session the run's average is not that number — 4:53 over 12 km
   * against a 4:40 target, for 10 km run at 4:42. The block's own stretch is graded
   * instead, and the average is kept beside it so the card can show both.
   */
  describe('block-aligned pace', () => {
    const session = {
      dayOfWeek: 3,
      name: 'חימום + 10 ק״מ בקצב',
      distanceMinKm: 12,
      distanceMaxKm: 12,
      steps: [
        { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'pace', targetPaceMinPerKm: 330, targetPaceMaxPerKm: 360 },
        { order: 2, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 285 },
      ],
    };
    const blockRun = {
      ...theRun,
      distance: 12000,
      duration: 3510,
      moving_duration: 3510,
      average_pace: 293,
      laps: [
        ...Array.from({ length: 2 }, () => ({ distance: 1000, duration: 345 })),
        ...Array.from({ length: 10 }, () => ({ distance: 1000, duration: 282 })),
      ],
    };

    beforeEach(() => {
      respond = (op) => {
        if (op.table === 'weekly_plans') {
          const isShared = op.calls.some(([m, a]) => m === 'eq' && a[0] === 'coach_id');
          return {
            data: isShared
              ? [{ week_start_date: '2026-09-06', parsed_workouts: { workouts: [session] }, created_at: '2026-09-05T00:00:00Z' }]
              : [],
            error: null,
          };
        }
        if (op.table === 'athletes') return { data: [{ group_id: 'g1' }], error: null };
        if (op.table === 'groups') return { data: [{ name: 'Group A - SUB 2:30' }], error: null };
        if (op.table === 'athlete_activities') return { data: [blockRun], error: null };
        return { data: [], error: null };
      };
    });

    it('grades the pace over the block and says which stretch that was', async () => {
      const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
      const pace = body.verdict.metrics.find((m: { key: string }) => m.key === 'pace');
      expect(pace).toMatchObject({
        status: 'on_target', actual: 282, plannedMin: 280, plannedMax: 285, deviation: 0,
      });
      expect(body.verdict.paceScope).toMatchObject({
        fromM: 2000, toM: 12000, plannedLengthM: 10000, truncated: false,
        source: 'laps', resolutionM: 1000,
      });
      // The average is still there to be shown next to it, unchanged.
      expect(body.verdict.wholeRunPace).toBe(293);
      // And every block, so the detail can list the warm-up separately.
      expect(body.blocks.blocks.map((b: { actualPace: number }) => b.actualPace))
        .toEqual([345, 282]);
    });

    /**
     * The score is what the ring shows, and the block verdict is what makes there be
     * one at all: a whole-run average that no band covers is `structured_session`,
     * which the scorer refuses to grade — so this session, run exactly as written, was
     * showing a dashed ring and "nothing to compare" with the answer beside it.
     */
    it('scores against the block verdict rather than withholding a number', async () => {
      const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
      expect(body.verdict).toMatchObject({ status: 'graded', score: 100, direction: 'on_target' });
    });
  });

  it('verdict.parts: weights sum to 1 on a graded verdict; a teammate gets no verdict at all', async () => {
    const body = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
    expect(body.verdict.status).toBe('graded');
    expectIosContract('academy.segments', body);
    const sum = body.verdict.parts.reduce((s: number, p: { weight: number }) => s + p.weight, 0);
    expect(sum).toBeCloseTo(1, 9);
    mayActFor.mockReturnValue(false);
    const denied = await (await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1&activityId=act-session`)).json();
    expect(denied.verdict).toBeNull();
    expectIosContract('academy.segments', denied);
  });

  it('requires a verified caller', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('nope', { status: 401 }) });
    expect((await call(`athleteId=${ATHLETE}&date=${DATE}&verdict=1`)).status).toBe(401);
  });
});

// 01.12 (native run detail mask): the runner hid pace on the run on screen. A teammate gets no
// bands and no verdict, flagged `paceHidden`; the runner and staff are never masked; a failed
// hidden-fields read fails closed. Same rule as details / stream / analysis.
describe('GET /api/academy/segments — hidden pace on the named run', () => {
  const withFeed = (feed: { data: unknown[] | null; error: unknown }) => {
    const base = respond;
    respond = (op) => (op.table === 'feed_items' ? feed : base(op));
  };
  const q = `athleteId=${ATHLETE}&date=${DATE}&bands=1&verdict=1&activityId=act-session`;

  it('teammate: bands null, verdict null, paceHidden true; fits the iOS contract; never reads the run', async () => {
    mayActFor.mockReturnValue(false);
    withFeed({ data: [{ payload: { hiddenFields: ['pace'] } }], error: null });
    const body = await (await call(q)).json();
    expectIosContract('academy.segments', body);
    expect(body).toEqual({ bands: null, verdict: null, paceHidden: true });
    expect(ops.some(o => o.table === 'athlete_activities')).toBe(false);
    expect(ops.some(o => o.table === 'weekly_plans')).toBe(false);
  });

  it('teammate, only heart rate hidden: the bands stay, no flag', async () => {
    mayActFor.mockReturnValue(false);
    withFeed({ data: [{ payload: { hiddenFields: ['heart_rate'] } }], error: null });
    const body = await (await call(q)).json();
    expect(Array.isArray(body.bands)).toBe(true);
    expect(body.paceHidden).toBeUndefined();
  });

  it('teammate, the hidden-fields read fails: fails closed', async () => {
    mayActFor.mockReturnValue(false);
    withFeed({ data: null, error: { message: 'boom' } });
    expect((await (await call(q)).json()).paceHidden).toBe(true);
  });

  it('the runner (or staff — mayActFor) keeps the bands and the verdict; the hidden fields are not even read', async () => {
    withFeed({ data: [{ payload: { hiddenFields: ['pace'] } }], error: null });
    const body = await (await call(q)).json();
    expectIosContract('academy.segments', body);
    expect(Array.isArray(body.bands)).toBe(true);
    expect(body.verdict).toBeTruthy();
    expect(body.paceHidden).toBeUndefined();
    expect(ops.some(o => o.table === 'feed_items')).toBe(false);
  });
});

/**
 * The gate when the run names its runner. The feed's run detail knows only the
 * activity id, so the route reads the athlete and the day off the run itself — and
 * every check (self-or-staff, hidden pace, youth) must then be about THAT athlete,
 * never about the caller. And a caller who names themselves cannot reach someone
 * else's run by its id: the day's activities are read for the named athlete only.
 */
describe('GET /api/academy/segments?verdict=1 — the gate on a run named only by its id', () => {
  const RUN_ID = 'cccccccc-0000-0000-0000-000000000003';
  const TEAMMATE = { athleteId: 'bbbbbbbb-0000-0000-0000-000000000002', isStaff: false };
  const owned = { ...theRun, id: RUN_ID, athlete_id: ATHLETE };
  const authed = (query: string) =>
    GET(new Request(`https://x/api/academy/segments?${query}`, { headers: { authorization: 'Bearer t' } }));

  beforeEach(() => {
    resolveVerifiedCaller.mockClear();
    mayActFor.mockClear();
    mayActFor.mockImplementation((c: { athleteId: string; isStaff: boolean }, id: string) =>
      c.isStaff || c.athleteId === id);
    stub([owned]);
    // Honour the athlete filter, as Postgres would: a run belongs to one athlete.
    const base = respond;
    respond = (op) => {
      const res = base(op);
      const byAthlete = op.calls.find(([m, a]) => m === 'eq' && a[0] === 'athlete_id')?.[1][1];
      if (op.table !== 'athlete_activities' || byAthlete === undefined) return res;
      return { ...res, data: (res.data || []).filter((r) => (r as { athlete_id?: string }).athlete_id === byAthlete) };
    };
  });

  it('a teammate opening the run gets { verdict: null }, judged on the runner the run names', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: TEAMMATE });
    const res = await authed(`activityId=${RUN_ID}&verdict=1`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdict: null });
    expect(mayActFor).toHaveBeenCalledWith(TEAMMATE, ATHLETE);
    // One read of the run to name its runner — and none of the day's activities.
    const acts = ops.filter((o) => o.table === 'athlete_activities');
    expect(acts).toHaveLength(1);
    expect(acts[0].calls).toContainEqual(['eq', ['id', RUN_ID]]);
  });

  it('the runner opening their own run by id gets the graded verdict', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ATHLETE, isStaff: false } });
    const body = await (await authed(`activityId=${RUN_ID}&verdict=1`)).json();
    expect(body.verdict).toMatchObject({ activityId: RUN_ID, status: 'graded' });
  });

  it('staff opening it by id get the verdict too', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { ...TEAMMATE, isStaff: true } });
    const body = await (await authed(`activityId=${RUN_ID}&verdict=1`)).json();
    expect(body.verdict).toMatchObject({ activityId: RUN_ID, status: 'graded' });
  });

  it('the per-segment mode by id is still a 403 to a teammate', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: TEAMMATE });
    expect((await authed(`activityId=${RUN_ID}`)).status).toBe(403);
  });

  it('naming yourself does not grade a teammate\'s run: the day is read for you, and their run is not in it', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: TEAMMATE });
    const body = await (await authed(`athleteId=${TEAMMATE.athleteId}&date=${DATE}&verdict=1&activityId=${RUN_ID}`)).json();
    expect(body.verdict).toBeNull();
    expect(body.reason).toBe('no completed activity on this day');
    expect(body.efforts).toBeUndefined();
    const day = ops.filter((o) => o.table === 'athlete_activities');
    expect(day.length).toBeGreaterThan(0);
    for (const op of day) expect(op.calls).toContainEqual(['eq', ['athlete_id', TEAMMATE.athleteId]]);
  });

  it('without a credential the run is not even read: 400 before the session check', async () => {
    const res = await call(`activityId=${RUN_ID}&verdict=1`);
    expect(res.status).toBe(400);
    expect(ops).toHaveLength(0);
    expect(resolveVerifiedCaller).not.toHaveBeenCalled();
  });

  it('a run id that is not a uuid is never looked up', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: TEAMMATE });
    const res = await authed(`activityId=act-session&verdict=1`);
    expect(res.status).toBe(400);
    expect(ops.some((o) => o.table === 'athlete_activities')).toBe(false);
  });
});
