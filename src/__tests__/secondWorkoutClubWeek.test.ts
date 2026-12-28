import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { ActualActivity } from '@/lib/academy/adherence';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/** Item 143: the CLUB's week with a morning and an evening workout, counted for a runner from SECOND_WORKOUT_CLUB_FROM on. */
let from: string | null = null, club: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, SECOND_WORKOUT_SHOWN_FROM: null }));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return club; } }));
const { otherRows, secondWorkouts, weekOfAll } = await import('@/lib/academy/same-day');
const { plannedForWeek } = await import('@/lib/academy/report');
const { assessWeek } = await import('@/lib/academy/adherence');

const WEEK = '2026-12-27', TUE = '2026-12-29';
const day = (list: Array<[string, number, object?]>) => (normalizeParsedWorkouts({
  workouts: list.map(([partKind, km, more], i) => ({ dayOfWeek: 2, name: partKind, partKind, partIndex: i + 1, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }], ...more })),
}) as unknown as { workouts: ParsedWorkout[] }).workouts;
const run = (id: string, km: number) => ({ id, date: TUE, distance: km * 1000, duration: km * 300, averagePace: 300, activityType: 'running' }) as ActualActivity;
/** The week as the coach's table reads it: [name, done, not known], and how many of how many. */
const read = (plan: ParsedWorkout[], runs: ActualActivity[], of: Record<number, string>, own = false, gone: Record<string, string> = {}) => {
  const stored = new Map([...Object.entries(of).map(([i, id]): [string, string[]] => [plan[Number(i)].workoutKey!, [id]]), ...Object.entries(gone).map(([key, id]): [string, string[]] => [key, [id]])]);
  const second = secondWorkouts(plan, WEEK, { own, runs, stored });
  const { planned } = plannedForWeek(plan, WEEK, { second });
  const week = assessWeek(planned, runs, undefined, second?.placed ?? stored);
  const others = otherRows(second, stored, week, runs).map((x) => x.row);
  const all = weekOfAll([...week.workouts, ...others]);
  return { rows: [...week.workouts, ...others].map((w) => [w.name, w.completed, ('notJudged' in w && w.notJudged) || false]), count: `${all.completedCount}/${all.plannedCount}` };
};
const two = day([['morning', 10], ['evening', 6]]);
beforeEach(() => { from = club = WEEK; });

describe('a morning and an evening workout in the club\'s week', () => {
  it('only one was run: the other is missed and hides behind nothing', () => {
    expect(read(two, [run('am', 10)], { 0: 'am' })).toEqual({ rows: [['morning', true, false], ['evening', false, false]], count: '1/2' });
    const evening = read(two, [run('pm', 6)], { 1: 'pm' });
    expect(evening.count).toBe('1/2');
    expect(evening.rows).toContainEqual(['morning', false, false]);
  });
  it('both were run: two of two, each run once', () => {
    expect(read(two, [run('am', 10), run('pm', 6)], { 0: 'am', 1: 'pm' }).count).toBe('2/2');
  });
  it('one long run that may have been both: the other is not known, and not missed', () => {
    expect(read(two, [run('long', 16)], { 0: 'long' })).toEqual({ rows: [['morning', true, false], ['evening', false, true]], count: '1/1' });
  });
  it('a run matched to neither: not put on the first, both are not known, and in no count', () => {
    for (const own of [false, true]) expect(read(two, [run('x', 6)], {}, own)).toEqual({ rows: [['morning', false, true], ['evening', false, true]], count: '0/0' });
    // The evening one has its own run: only the other run is not known.
    expect(read(two, [run('x', 10), run('pm', 6)], { 1: 'pm' })).toEqual({ rows: [['morning', false, true], ['evening', true, false]], count: '1/1' });
    expect(read(two, [], {}).count).toBe('0/2');
    from = club = null;
    expect(read(two, [run('x', 6)], {})).toEqual({ rows: [['morning', true, false]], count: '1/1' });
  });
  it('a run matched to a workout that is no longer in the week: neither is missed because of it', () => {
    const gone = { 'day-2-part-3-single': 'x' };
    for (const own of [false, true]) {
      expect(read(two, [run('x', 10)], {}, own, gone)).toEqual({ rows: [['morning', false, true], ['evening', false, true]], count: '0/0' });
      expect(read(two, [run('x', 10), run('pm', 6)], { 1: 'pm' }, own, gone)).toEqual({ rows: [['morning', false, true], ['evening', true, false]], count: '1/1' });
      expect(read(two, [run('am', 10), run('x', 6)], { 0: 'am' }, own, gone)).toEqual({ rows: [['morning', true, false], ['evening', false, true]], count: '1/1' });
    }
  });
  it('an evening one that is optional is never missed', () => {
    expect(read(day([['morning', 10], ['evening', 6, { optional: true }]]), [run('am', 10)], { 0: 'am' }).count).toBe('1/1');
  });
  it('a practice in parts is one, and so are two mains; in a trainee\'s own week two mains are two', () => {
    expect(read(day([['warmup', 2], ['main', 8], ['cooldown', 2]]), [run('a', 8)], { 1: 'a' }).rows).toHaveLength(1);
    const mains = day([['main', 10], ['main', 6]]);
    expect(read(mains, [run('a', 10)], { 0: 'a' }).rows).toHaveLength(1);
    expect(read(mains, [run('a', 10)], { 0: 'a' }, true).rows).toHaveLength(2);
  });
  it.each<[string, string | null, string | null]>([['none', null, null], ['only a trainee\'s own week', WEEK, null], ['only the club\'s', null, WEEK], ['the club\'s, after this week', WEEK, '2027-01-03']])(
    'start day: %s: as before, one a day', (_n, own, theirs) => {
      from = own; club = theirs;
      expect(secondWorkouts(two, WEEK, { own: false, runs: [], stored: new Map() })).toBeNull();
    });
});
