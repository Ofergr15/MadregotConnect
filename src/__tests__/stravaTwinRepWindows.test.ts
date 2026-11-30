import { describe, expect, it } from 'vitest';
import { gradeWorkoutBlocks, plannedBlocks, traceFromLaps } from '@/lib/academy/execution';
import { flattenPlannedSteps } from '@/lib/academy/segments';
import { normalizeStoredLaps, type StoredLap } from '@/lib/garmin/laps';
import { VERDICT_RUNS } from './fixtures/verdict-runs';

/**
 * Task 258 (the #282 finding): the Strava copy of the 6×2 km double — 1 km splits, no stamps,
 * no step list — graded 3 of 6 reps "slower" while the Garmin copy was right. Now, on a lap
 * trace, each rep is searched for where the plan puts it (after the warm-up / the recovery
 * jog), and when no full-length window avoids the jog, the laps wholly inside the rep are
 * graded (recovery-aware window).
 */

const run = (id: string) => VERDICT_RUNS.find((r) => r.id === id)!;
const grade = (id: string) => {
  const r = run(id);
  return gradeWorkoutBlocks(r.workout, traceFromLaps(normalizeStoredLaps(r.laps)));
};
// The Garmin copy's real rep paces (fixtures/verdict-runs.ts, doublePaces).
const REAL = [214, 215, 210, 210, 205, 217];

describe('6×2 km, Strava km splits only', () => {
  it('every rep graded, every rep on target — as the Garmin copy', () => {
    const strava = grade('tue-double-strava');
    expect(strava.source).toBe('laps');
    expect(strava.resolutionM).toBe(1000);
    expect(`${strava.onTargetCount}/${strava.gradedCount}`).toBe('6/6');
    expect(strava.blocks.map((b) => b.status)).toEqual(Array(6).fill('on_target'));
  });

  it('each rep within 8 s/km of its real pace, and no window reaches into the 3 km warm-up', () => {
    const strava = grade('tue-double-strava');
    strava.blocks.forEach((b, i) => expect(Math.abs((b.actualPace ?? 0) - REAL[i]), `rep ${i + 1}`).toBeLessThanOrEqual(8));
    expect(strava.blocks[0].window!.startM).toBeGreaterThanOrEqual(3000);
    // windows in plan order, never overlapping
    for (let i = 1; i < strava.blocks.length; i++) expect(strava.blocks[i].window!.startM).toBeGreaterThanOrEqual(strava.blocks[i - 1].window!.endM);
  });

  it('the reps that straddle a jog are graded on the inner laps (one lap shorter), and say so', () => {
    const inner = grade('tue-double-strava').blocks.filter((b) => b.innerWindow);
    expect(inner.length).toBeGreaterThan(0);
    for (const b of inner) expect(b.window!.endM - b.window!.startM).toBe(1000);
  });

  it('the Garmin copy grades the real paces exactly, rep by rep', () => {
    const garmin = grade('tue-double-garmin');
    expect(garmin.blocks.map((b) => b.actualPace)).toEqual(REAL);
    expect(garmin.blocks.some((b) => b.innerWindow)).toBe(false);
  });
});

describe('what does not change', () => {
  const slap = (distance: number, duration: number): StoredLap => ({ distance, duration, averagePace: Math.round(duration / (distance / 1000)), averageHR: null, maxHR: null });
  const steady = {
    dayOfWeek: 2, name: 'tempo',
    steps: [
      { order: 0, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
      { order: 1, type: 'active', durationType: 'distance', durationValue: 6000, targetType: 'pace', targetPaceMinPerKm: 270, targetPaceMaxPerKm: 270 },
    ],
  } as never;

  it('a steady block is never shortened to flatter it (it is not a rep)', () => {
    expect(plannedBlocks(flattenPlannedSteps(steady))[0]).toMatchObject({ rep: false, gapBeforeM: 2000 });
    // 2 km easy, then 6 km of which the last km fell apart: graded over a full 6 km, never 5.
    const laps = [slap(1000, 360), slap(1000, 360), ...Array(5).fill(0).map(() => slap(1000, 270)), slap(1000, 360)];
    const r = gradeWorkoutBlocks(steady, traceFromLaps(normalizeStoredLaps(laps)));
    expect(r.blocks[0]).toMatchObject({ status: 'slower', actualPace: 285 });
    expect(r.blocks[0].window!.endM - r.blocks[0].window!.startM).toBe(6000);
    expect(r.blocks[0].innerWindow).toBeUndefined();
  });

  it('the rep metadata: gap before = the planned unpaced metres, reps flagged', () => {
    const blocks = plannedBlocks(flattenPlannedSteps(run('tue-double-strava').workout));
    expect(blocks.map((b) => b.gapBeforeM)).toEqual([3000, 500, 500, 500, 500, 500]);
    expect(blocks.every((b) => b.rep)).toBe(true);
  });
});
