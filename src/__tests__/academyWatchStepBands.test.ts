import { describe, expect, it } from 'vitest';
import { dominantWatchStep, gradeWatchSteps } from '@/lib/academy/watch-steps';
import type { Lane } from '@/lib/academy/group-lane';
import type { ExecutedStep } from '@/lib/garmin/executed-workout';
import type { StoredLap } from '@/lib/garmin/laps';

/**
 * Which pace band a watch step is graded against, per lane.
 *
 * Most steps carry no machine target, so `gradeWatchSteps` gets its band from the coach's
 * note: `stepPaceBand` → `lanePaceFromNotes`, where plain / (single) / ((double)) brackets
 * are lanes 1 / 2 / 3. `academyWatchSteps.test.ts` covers the grading around the band;
 * this file covers the notations the band is read from, through the grader itself.
 */

const LANES: Lane[] = [1, 2, 3];

const step = (over: Partial<ExecutedStep> = {}): ExecutedStep => ({
  stepIndex: 0, intensity: 'ACTIVE', durationType: 'DISTANCE', distanceM: 1000, ...over,
});

const lap = (duration: number, wktStepIndex = 0): StoredLap => ({
  distance: 1000, duration, averagePace: duration, averageHR: null, maxHR: null, wktStepIndex,
});

/** A one-step workout, run as a single kilometre at `pace` sec/km. */
const grade = (over: Partial<ExecutedStep>, lane: Lane, pace = 270, paceSec?: number) =>
  gradeWatchSteps({ name: null, createdAt: null, steps: [step(over)] }, [lap(pace)], lane, paceSec)!
    .steps[0];

const bandsOf = (over: Partial<ExecutedStep>) => LANES.map(lane => {
  const s = grade(over, lane);
  return [s.plannedPaceMin, s.plannedPaceMax];
});

describe('gradeWatchSteps pace bands from bracket notes', () => {
  it.each([
    ['single paces', '4:25 (4:35) ((4:45))', [[265, 265], [275, 275], [285, 285]]],
    ['no spaces', '3:35(3:45)((3:55))', [[215, 215], [225, 225], [235, 235]]],
    ['ranges', '4:15-4:25 (4:25-4:35) ((4:35-4:45))', [[255, 265], [265, 275], [275, 285]]],
    ['en and em dashes with spaces', '4:15 – 4:25 (4:25 — 4:35) ((4:35 – 4:45))', [[255, 265], [265, 275], [275, 285]]],
    ['ranges written slow to fast', '4:25-4:15 (4:35-4:25) ((4:45-4:35))', [[255, 265], [265, 275], [275, 285]]],
    ['a range for one lane only', '4:20 (4:25-4:35) ((4:45))', [[260, 260], [265, 275], [285, 285]]],
    ['Hebrew text around the paces', 'קצב מרתון 4:25 (4:35) ((4:45)) לפי תחושה', [[265, 265], [275, 275], [285, 285]]],
    // The distance must not be taken for a pace, and the pace after it must be.
    ['a distance before the paces', '22km - 4:25 (4:35) ((4:45))', [[265, 265], [275, 275], [285, 285]]],
  ])('reads each lane its own band: %s', (_name, notes, expected) => {
    expect(bandsOf({ notes })).toEqual(expected);
  });

  it.each([
    ['a single pace', '4:30', [270, 270]],
    ['a range', '5:00-5:30', [300, 330]],
  ])('gives all three lanes the same band when the note has no brackets: %s', (_name, notes, band) => {
    expect(bandsOf({ notes })).toEqual([band, band, band]);
  });

  it.each([
    ['no note', undefined],
    ['an empty note', ''],
    ['an instruction', 'עלייה'],
    ['brackets without paces', 'קל (בינוני) ((חזק))'],
  ])('leaves the step ungraded in every lane: %s', (_name, notes) => {
    for (const lane of LANES) {
      expect(grade({ notes }, lane)).toMatchObject({
        graded: false, plannedPaceMin: null, plannedPaceMax: null, status: 'unknown',
      });
    }
  });

  it.each(['REST', 'RECOVERY'])('never takes a target from the brackets on a %s step', intensity => {
    for (const lane of LANES) {
      expect(grade({ intensity, notes: '5:00 (5:15) ((5:30))' }, lane))
        .toMatchObject({ graded: false, status: 'unknown' });
    }
  });

  it('uses a machine target over the brackets, in every lane', () => {
    expect(bandsOf({ paceMin: 250, paceMax: 256, notes: '4:25 (4:35) ((4:45))' }))
      .toEqual([[250, 256], [250, 256], [250, 256]]);
  });

  // Half a machine target is not a band; the coach's note still is.
  it.each([{ paceMin: 250 }, { paceMax: 256 }])('falls back to the brackets on a one-sided target: %o', half => {
    expect(bandsOf({ ...half, notes: '4:25 (4:35) ((4:45))' }))
      .toEqual([[265, 265], [275, 275], [285, 285]]);
  });
});

describe('gradeWatchSteps verdicts against the lane band', () => {
  const notes = '4:15-4:25 (4:25-4:35) ((4:35-4:45))';

  // Each lane's own edges, with a 5 s tolerance: one second past either is off target.
  it.each<[Lane, number, number]>([
    [1, 255, 265], [2, 265, 275], [3, 275, 285],
  ])('puts the tolerance around lane %i\'s own band', (lane, min, max) => {
    const statusAt = (pace: number) => grade({ notes }, lane, pace, 5).status;
    expect([min - 6, min - 5, max + 5, max + 6].map(statusAt))
      .toEqual(['faster', 'on_target', 'on_target', 'slower']);
  });

  it('gives one run a different verdict in each lane', () => {
    expect(LANES.map(lane => grade({ notes: '4:25 (4:35) ((4:45))' }, lane, 275, 5).status))
      .toEqual(['slower', 'on_target', 'faster']);
  });

  it('reads the lane step by step, and carries it into the headline step', () => {
    const workout = {
      name: null, createdAt: null,
      steps: [
        step({ stepIndex: 0, intensity: 'WARMUP', notes: '5:00-5:30' }),
        step({ stepIndex: 1, distanceM: 2000, notes: '4:25 (4:35) ((4:45))' }),
        step({ stepIndex: 2, notes: '3:50 (4:00) ((4:10))' }),
      ],
    };
    const laps = [lap(315, 0), lap(285, 1), lap(285, 1), lap(250, 2)];

    const lane3 = gradeWatchSteps(workout, laps, 3, 5)!;
    expect(lane3.steps.map(s => [s.plannedPaceMin, s.plannedPaceMax, s.status])).toEqual([
      [300, 330, 'on_target'], [285, 285, 'on_target'], [250, 250, 'on_target'],
    ]);
    expect(lane3).toMatchObject({ gradedCount: 3, onTargetCount: 3 });
    expect(dominantWatchStep(lane3)).toMatchObject({ index: 1, plannedPaceMin: 285, status: 'on_target' });

    const lane1 = gradeWatchSteps(workout, laps, 1, 5)!;
    expect(lane1).toMatchObject({ gradedCount: 3, onTargetCount: 1 });
    expect(dominantWatchStep(lane1)).toMatchObject({ index: 1, plannedPaceMin: 265, status: 'slower' });
  });
});
