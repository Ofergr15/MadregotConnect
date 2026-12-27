import { describe, expect, it } from 'vitest';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { assessWeek as assessWeekBy, assessWorkout, averageScore, buildPlannedWorkout, DEFAULT_TOLERANCES, type ActualActivity } from '@/lib/academy/adherence';
import { complianceOf } from '@/lib/academy/compliance';
import { boardRow, offLineOf } from '@/lib/academy/board';
import { rowStatus } from '@/lib/academy/trainee-home';
import { buildWorkoutSheet } from '@/lib/academy/workout-sheet';
import { effortReportFor, segmentReportFor } from '@/lib/plan-execution/resolve';
import { buildVerdict } from '@/lib/plan-execution/verdict';
import { reportRows } from '@/lib/academy/report-preview';
import { academyWeeklyReportEmail } from '@/lib/email';

// Row 68, switch run_no_distance_half_time: a run with no distance (a treadmill) on a session in km is done, with no percent, when it
// lasted at least half of the session's time. A shorter one, and every one with the switch off, is read as before.

const DAY = '2026-12-13';
/** The tolerances with the switch on. */
const ON = { ...DEFAULT_TOLERANCES, noKmByTime: true as const };
const assessWeek = (p: Parameters<typeof assessWeekBy>[0], a: ActualActivity[]) => assessWeekBy(p, a, ON);
const step = (over: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 310, ...over } as WorkoutStep);
const workout = (over: Partial<ParsedWorkout> = {}): ParsedWorkout => ({ dayOfWeek: 0, name: 'session', steps: [step({})], ...over } as ParsedWorkout);
const KM = workout();
const RANGE = workout({ distanceMinKm: 8, distanceMaxKm: 13 } as Partial<ParsedWorkout>);
const timed = (sec: number, over: Partial<WorkoutStep> = {}) => step({ durationType: 'time', durationValue: sec, targetType: 'no_target', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: undefined, ...over });
const reps = (n: number, metres: number, over: Partial<WorkoutStep> = {}) => Array.from({ length: n }, () => step({ type: 'interval', durationValue: metres, targetPaceMinPerKm: 240, targetPaceMaxPerKm: 245, ...over }));
/** 15 minutes and then 6 km of reps: the metres carry it. */
const REPS = workout({ steps: [timed(900, { type: 'warmup' }), ...reps(6, 1000)] });
const MINUTES = workout({ steps: [step({ durationType: 'time', durationValue: 2400 })] });
const ran = (over: Partial<ActualActivity> = {}): ActualActivity => ({ id: 'r1', date: DAY, distance: 0, duration: 1800, movingDuration: 1800, averagePace: null, activityType: 'treadmill_running', ...over });
const grade = (w: ParsedWorkout, a: ActualActivity | null = ran(), tol = ON as typeof DEFAULT_TOLERANCES) => assessWorkout(buildPlannedWorkout(w, DAY), a, tol);
const statusOf = (r: ReturnType<typeof grade>, score: number | null = null) => rowStatus({ date: DAY, today: '2026-12-14', completed: r.completed, distanceStatus: r.distance.status, distancePct: r.distance.pct, distanceRangePct: r.distance.rangePct, score });

describe.each([['one number', KM], ['a range the coach wrote', RANGE], ['reps in metres after minutes', REPS]])('%s, run with no distance', (_n, w) => {
  const row = grade(w);
  it('is done, and nothing of it is graded', () => {
    expect(row).toMatchObject({ completed: true, noDistance: true, distance: { status: 'unknown', pct: null, actual: 0 }, duration: { status: 'unknown', pct: null, actual: 1800 }, pace: { status: 'unknown' } });
    expect(row.distance.rangePct).toBeUndefined();
  });
  it('the home row says done, with no percent', () => expect(statusOf(row)).toEqual({ kind: 'done', score: null }));
  it('the board is green, with no "0 instead of 10"', () => {
    const b = boardRow(row, '2026-12-14');
    expect(b.compliance).toEqual({ color: 'green', caret: null, ratio: null, measure: null });
    expect(offLineOf(b)).toBeNull();
  });
  it('the verdict has no percent, whatever its laps say', () => {
    const laps = Array.from({ length: 6 }, () => ({ distance: 0, duration: 300, averagePace: 300, averageHR: null })) as never;
    const v = buildVerdict({ activityId: 'r1', athleteId: 'a', adherence: { ...row, pace: { ...row.pace, status: 'slower', actual: 330, comparedMin: 300, comparedMax: 310 } }, segments: segmentReportFor(w, laps, 5), efforts: effortReportFor(w, laps, 5) });
    expect(v).toMatchObject({ status: 'ungraded', score: null, direction: 'unknown', basis: null, effortCounts: null, reps: [] });
  });
  it('the open workout: no "less than planned" on the km or on the minutes', () => {
    const s = buildWorkoutSheet({ row: { ...row, execution: null, workPace: null } as never, tolerances: DEFAULT_TOLERANCES, today: '2026-12-14', activity: null, feedback: null });
    expect(s).toMatchObject({ status: { kind: 'done', score: null }, badge: null, distance: { verdict: null }, time: { actualSec: 1800, verdict: null } });
  });
});

const full = ran({ id: 'r2', date: '2026-12-15', distance: 10000, duration: 3050, movingDuration: 3050, averagePace: 305 });
const twoDays = [buildPlannedWorkout(KM, DAY), buildPlannedWorkout(KM, '2026-12-15')];

describe('in no average: neither 0 nor 100', () => {
  it('beside a missed day the week is 0, not half; beside a full one it is 1', () => {
    expect(assessWeek(twoDays, [ran()])).toMatchObject({ plannedCount: 2, completedCount: 1, completionRate: 0.5, avgScore: 0 });
    expect(assessWeek(twoDays, [ran(), full])).toMatchObject({ completedCount: 2, avgScore: 1 });
  });
  it('a week of nothing else has no average, and one with no plan is 0 as before', () => {
    expect(assessWeek([twoDays[0]], [ran()])).toMatchObject({ plannedCount: 1, completedCount: 1, completionRate: 1, avgScore: null });
    expect(assessWeek([], [ran()]).avgScore).toBe(0);
    expect(averageScore([])).toBeNull();
  });
  it('the weekly mail says there is no score, and the preview gives the same rows', () => {
    const week = assessWeek([twoDays[0]], [ran()]);
    const rows = reportRows({ athletes: [{ athleteId: 'a', name: 'Dee', week }] } as never);
    const { html } = academyWeeklyReportEmail({ weekStart: DAY, weekEnd: '2026-12-19', rows });
    expect(html).toContain('ללא ציון');
    expect(html).toContain('100%'); // done 1 of 1
    expect(html).not.toMatch(/NaN|>0%/);
  });
  it('the coach queue shows no score for it', () => {
    const v = buildVerdict({ activityId: 'r1', athleteId: 'a', adherence: grade(KM), segments: null });
    expect(v.score).toBeNull();
  });
});

describe('which measure carries the session', () => {
  const EASY_STRIDES = (over: Partial<WorkoutStep> = {}) => workout({ steps: [timed(2400), ...reps(4, 100, over)] });
  const free = { targetType: 'no_target', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: undefined } as Partial<WorkoutStep>;
  const min = (m: number) => ran({ duration: m * 60, movingDuration: m * 60 });

  it.each([['with a pace', {}], ['with no pace', free]])('40 minutes and 4×100 m %s: by its minutes', (_n, over) => {
    const w = EASY_STRIDES(over);
    expect(grade(w, min(42))).toMatchObject({ byMinutes: true, score: 1, duration: { status: 'on_target' }, distance: { status: 'unknown', pct: null } });
    expect(grade(w, min(21))).toMatchObject({ byMinutes: true, score: 0, duration: { status: 'under' } });
    expect(grade(w, min(42))).not.toHaveProperty('noDistance');
    expect(boardRow(grade(w, min(42)), '2026-12-14').compliance).toMatchObject({ color: 'green', measure: 'time' });
    const short = boardRow(grade(w, min(21)), '2026-12-14');
    expect(short.compliance).toMatchObject({ caret: 'down', measure: 'time' });
    expect(offLineOf(short)).toMatchObject({ unit: 'min', actual: '21' });
    // Both days are in the average: one is short, one is good.
    const days = [buildPlannedWorkout(w, DAY), buildPlannedWorkout(w, '2026-12-15')];
    expect(assessWeek(days, [min(21), { ...min(42), id: 'r2', date: '2026-12-15' }]).avgScore).toBe(0.5);
  });

  it.each([['with a pace', {}], ['with no pace', free]])('its percent is of the minutes, and its strides are not "0 of 4 reps"; %s', (_n, over) => {
    const w = EASY_STRIDES(over);
    const laps = Array.from({ length: 5 }, () => ({ distance: 0, duration: 500, averagePace: null, averageHR: null })) as never;
    const of = (m: number) => buildVerdict({ activityId: 'r1', athleteId: 'a', adherence: grade(w, min(m)), segments: segmentReportFor(w, laps, 5), efforts: effortReportFor(w, laps, 5) });
    expect(of(42)).toMatchObject({ status: 'graded', score: 100, effortCounts: null, reps: [] });
    expect(of(21).score).toBeLessThan(60);
  });

  it('10 minutes and 8 km: by its km, so done and not graded', () => {
    const w = workout({ steps: [timed(600), step({ durationValue: 8000 })] });
    expect(grade(w, min(26))).toMatchObject({ noDistance: true, duration: { status: 'unknown' } });
    expect(grade(w, min(20))).toMatchObject({ distance: { status: 'under', pct: 0 }, score: 0 });
  });

  it('kilometres the coach wrote stay km, whatever the steps say in time', () => {
    expect(grade(workout({ steps: [timed(2400)], distanceMinKm: 8, distanceMaxKm: 8 } as Partial<ParsedWorkout>))).toMatchObject({ noDistance: true });
  });

  it('mostly open steps: neither measure, so done, not graded and in no average', () => {
    const open = workout({ steps: [step({ type: 'warmup', durationType: 'open', durationValue: undefined, ...free } as Partial<WorkoutStep>), timed(300)] });
    expect(grade(open)).toMatchObject({ noDistance: true });
    expect(assessWeek([buildPlannedWorkout(open, DAY)], [ran()]).avgScore).toBeNull();
  });

  it('with a distance the same session is graded as before', () => {
    const row = grade(EASY_STRIDES(free), ran({ distance: 8000, duration: 2700, movingDuration: 2700 }));
    expect(row).not.toHaveProperty('byMinutes');
    expect(row.duration.status).toBe('unknown');
    expect(row.distance.status).not.toBe('unknown');
  });
});

it('a distance that has not arrived is read as 0: done, in no average, and graded once it is there', () => {
  const read = (distance: number | null) => ran({ distance: Number(distance) || 0, averagePace: distance ? 305 : null, duration: 3050, movingDuration: 3050 });
  expect(grade(KM, read(null))).toMatchObject({ completed: true, noDistance: true });
  expect(assessWeek([twoDays[0]], [read(null)]).avgScore).toBeNull();
  expect(grade(KM, read(10000))).toMatchObject({ distance: { status: 'on_target' }, score: 1 });
  expect(assessWeek([twoDays[0]], [read(10000)]).avgScore).toBe(1);
});

it('the week: counted as done, and its average is not pulled down', () => {
  expect(assessWeek(twoDays, [ran(), full])).toMatchObject({ plannedCount: 2, completedCount: 2, avgScore: 1 });
});

it('a session written in minutes is still graded, by its minutes', () => {
  const short = grade(MINUTES, ran({ duration: 1200, movingDuration: 1200 }));
  expect(short).toMatchObject({ score: 0, distance: { status: 'unknown', pct: null }, duration: { status: 'under', pct: 0.5 } });
  expect(short).not.toHaveProperty('noDistance');
  expect(grade(MINUTES, ran({ duration: 2400, movingDuration: 2400 })).score).toBe(1);
  expect(complianceOf({ date: DAY, today: DAY, completed: true, plannedM: null, actualM: 0, plannedSec: 2400, actualSec: 1200, plannedInTime: true })).toMatchObject({ color: 'yellow', measure: 'time', ratio: 0.5 });
});

it('a short run that has a distance is still measured, and a day not run is still not done', () => {
  const short = grade(KM, ran({ distance: 400 }));
  expect(short).toMatchObject({ distance: { status: 'under' } });
  expect(short).not.toHaveProperty('noDistance');
  expect(statusOf(short)).toMatchObject({ kind: 'partial', pct: 4 });
  expect(boardRow(short, '2026-12-14').compliance).toMatchObject({ color: 'orange', caret: 'down', measure: 'distance' });
  expect(statusOf(grade(KM, null))).toEqual({ kind: 'missed' });
  expect(grade(KM, null).score).toBe(0);
});

describe('at least half of the time', () => {
  const sec = (n: number, over: Partial<ActualActivity> = {}) => ran({ duration: n, movingDuration: n, ...over });
  const plain = (w: ParsedWorkout, a: ActualActivity | null) => grade(w, a, DEFAULT_TOLERANCES);

  // 10 km at 5:05: 3050 seconds. 8 km of it: 2440. 10 km with no pace, at the 5:30 we assume: 3300.
  it.each([
    ['10 km', KM, 1525],
    ['8 to 13 km: by the 8', RANGE, 1220],
    ['10 km the coach wrote, no steps', workout({ steps: [], distanceMinKm: 10, distanceMaxKm: 10 } as Partial<ParsedWorkout>), 1650],
    ['10 km the coach wrote, steps for 1 km', workout({ steps: [step({ durationValue: 1000 })], distanceMinKm: 10, distanceMaxKm: 10 } as Partial<ParsedWorkout>), 1650],
  ])('%s: exactly half counts, a second less is read as before', (_n, w, half) => {
    expect(grade(w, sec(half))).toMatchObject({ completed: true, noDistance: true, distance: { pct: null }, duration: { pct: null } });
    expect(grade(w, sec(half - 1))).toEqual(plain(w, sec(half - 1)));
    expect(grade(w, sec(half - 1))).toMatchObject({ distance: { status: 'under', pct: 0 }, score: 0 });
  });
  it('a session in minutes below its half is read as before too', () => {
    expect(grade(MINUTES, sec(1200))).toMatchObject({ byMinutes: true });
    expect(grade(MINUTES, sec(1199))).toEqual(plain(MINUTES, sec(1199)));
  });
  it('a watch that called none of the time moving is read by its whole time, and no time at all is not half', () => {
    expect(grade(KM, sec(1800, { movingDuration: 0 }))).toMatchObject({ noDistance: true, duration: { actual: 1800 } });
    expect(grade(KM, sec(0))).toEqual(plain(KM, sec(0)));
  });
});

describe('with the switch off nothing changes', () => {
  const laps = Array.from({ length: 6 }, () => ({ distance: 0, duration: 300, averagePace: 300, averageHR: null })) as never;

  it.each([['one number', KM], ['a range', RANGE], ['reps', REPS]])('%s: 0%% of its km, as before', (_n, w) => {
    const row = grade(w, ran(), DEFAULT_TOLERANCES);
    expect(row).toMatchObject({ completed: true, distance: { status: 'under', actual: 0, pct: 0 }, score: 0 });
    for (const key of ['noDistance', 'byMinutes', 'metreSteps']) expect(row).not.toHaveProperty(key);
    expect(assessWeekBy([buildPlannedWorkout(w, DAY)], [ran()])).toMatchObject({ completedCount: 1, avgScore: 0 });
    expect(statusOf(row)).not.toMatchObject({ kind: 'done' });
    expect(buildVerdict({ activityId: 'r1', athleteId: 'a', adherence: row, segments: segmentReportFor(w, laps, 5), efforts: effortReportFor(w, laps, 5) }).status).toBe('graded');
  });
  it('the planned workout is sent with the keys it had', () => {
    for (const key of ['inKm', 'metreSteps', 'writtenSec', 'leastSec']) expect(buildPlannedWorkout(KM, DAY)).not.toHaveProperty(key);
  });
});
