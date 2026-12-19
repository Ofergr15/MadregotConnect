import { describe, it, expect } from 'vitest';
import { findPlannedEfforts, flattenPlannedSteps, type Lap, type PlannedSegment } from '@/lib/academy/segments';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

// A rep is one lap. Two reps and the recovery between them are never one effort:
// not when the watch recorded them as separate laps that happen to add up to a
// longer planned rep, and not when a missed lap press left them in a single lap.

function step(over: Partial<WorkoutStep>): WorkoutStep {
  return { stepOrder: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'no_target', ...over } as WorkoutStep;
}

const rep = (over: Partial<WorkoutStep> = {}) =>
  step({ targetType: 'pace', targetPaceMinPerKm: 235, targetPaceMaxPerKm: 245, ...over });

/** `count` × (rep + recovery). */
const set = (count: number, work: WorkoutStep, recovery: WorkoutStep = step({ type: 'recovery', durationValue: 200 })) =>
  step({ durationType: 'open', repeatCount: count, repeatSteps: [work, recovery] });

const plan = (...steps: WorkoutStep[]): PlannedSegment[] =>
  flattenPlannedSteps({ name: 'W', dayOfWeek: 0, steps } as ParsedWorkout);

const lap = (distance: number, pace: number): Lap => ({ distance, duration: (distance / 1000) * pace, averagePace: pace });
const timedLap = (duration: number, pace: number): Lap => ({ distance: (duration * 1000) / pace, duration, averagePace: pace });

/** One lap holding all of `laps`, as recorded when nobody pressed lap in between. */
function merged(...laps: Lap[]): Lap {
  const distance = laps.reduce((sum, l) => sum + l.distance, 0);
  const duration = laps.reduce((sum, l) => sum + l.duration, 0);
  return { distance, duration, averagePace: Math.round(duration / (distance / 1000)) };
}

const warmup = lap(2500, 340);
const jog = lap(200, 420);

describe('findPlannedEfforts — reps are not merged across recoveries', () => {
  it('counts each rep on its own, with its own pace, when recoveries sit between them', () => {
    const paces = [236, 244, 239, 241, 237, 243];
    const r = findPlannedEfforts(plan(set(6, rep())), [warmup, ...paces.flatMap(p => [lap(400, p), jog])]);
    expect(r.requirements).toHaveLength(1);
    expect(r.requirements[0]).toMatchObject({ distanceM: 400, needed: 6, attempted: 6, found: 6 });
    // No value here is an average over a rep and its neighbour or its jog.
    expect(r.requirements[0].paces).toEqual(paces);
    expect(r.verdict).toBe('confirmed');
  });

  it('does not add up rep + recovery + rep into one longer planned rep', () => {
    // 400 + 200 + 400 is exactly the 1000 m asked for, but no 1000 m was run.
    const r = findPlannedEfforts(plan(set(2, rep({ durationValue: 1000 }))), [
      warmup, lap(400, 240), jog, lap(400, 240), jog, lap(400, 240), jog, lap(400, 240),
    ]);
    expect(r.requirements[0]).toMatchObject({ attempted: 0, found: 0, paces: [], verifiable: false });
    expect(r.verdict).toBe('unverifiable');
    expect(r.reason).toBe('laps_too_coarse');
  });

  it('does not add up timed reps into one longer timed rep', () => {
    // 90 s + 60 s + 90 s fills a 4-minute rep on the clock.
    const work = rep({ durationType: 'time', durationValue: 240 });
    const r = findPlannedEfforts(plan(set(2, work)), [
      warmup, timedLap(90, 240), timedLap(60, 420), timedLap(90, 240), timedLap(60, 420),
    ]);
    expect(r.requirements[0]).toMatchObject({ matchBy: 'duration', attempted: 0, verifiable: false });
    expect(r.verdict).toBe('unverifiable');
  });

  it('keeps reps apart when the recovery was stood still', () => {
    // A standing rest is a lap with no distance, dropped before matching. That
    // leaves the reps next to each other in the list, which must not join them.
    const standing: Lap = { distance: 0, duration: 90 };
    const r = findPlannedEfforts(plan(set(4, rep())), [
      warmup, lap(400, 238), standing, lap(400, 240), standing, lap(400, 242), standing, lap(400, 244), standing,
    ]);
    expect(r.requirements[0]).toMatchObject({ needed: 4, attempted: 4, found: 4, paces: [238, 240, 242, 244] });
  });

  it('counts every rep once across the longer rest between two sets', () => {
    // 2 × (3×400): one requirement of six, and six separate laps to answer it.
    const r = findPlannedEfforts(
      plan(set(3, rep()), step({ type: 'rest', durationType: 'time', durationValue: 180 }), set(3, rep())),
      [
        warmup, lap(400, 236), jog, lap(400, 237), jog, lap(400, 238), jog,
        lap(450, 480), // the walk between the sets: rep length, nowhere near rep pace
        lap(400, 241), jog, lap(400, 242), jog, lap(400, 243),
      ],
    );
    expect(r.requirements).toHaveLength(1);
    expect(r.requirements[0]).toMatchObject({ needed: 6, attempted: 6, found: 6 });
    expect(r.requirements[0].paces).toEqual([236, 237, 238, 241, 242, 243]);
  });
});

describe('findPlannedEfforts — a lap that swallowed a recovery', () => {
  it('is not credited as a rep, nor as the two reps inside it', () => {
    const r = findPlannedEfforts(plan(set(6, rep())), [
      warmup, lap(400, 240), jog, lap(400, 240), jog,
      merged(lap(400, 240), jog, lap(400, 240)), jog, // forgot to press
      lap(400, 240), jog, lap(400, 240),
    ]);
    expect(r.requirements[0]).toMatchObject({ needed: 6, attempted: 4, found: 4, paces: [240, 240, 240, 240] });
    expect(r.verdict).toBe('partial');
  });

  it('leaves the set unverifiable, not missed, when every rep was recorded that way', () => {
    const pair = merged(lap(400, 240), jog, lap(400, 240));
    const r = findPlannedEfforts(plan(set(6, rep())), [warmup, pair, jog, pair, jog, pair]);
    expect(r.requirements[0]).toMatchObject({ attempted: 0, verifiable: false });
    expect(r.verdict).toBe('unverifiable');
  });

  it('is not credited on the clock either', () => {
    const work = rep({ durationType: 'time', durationValue: 90 });
    const r = findPlannedEfforts(plan(set(4, work)), [
      warmup, timedLap(90, 240), timedLap(60, 420),
      merged(timedLap(90, 240), timedLap(60, 420), timedLap(90, 240)), timedLap(60, 420), timedLap(90, 240),
    ]);
    expect(r.requirements[0]).toMatchObject({ matchBy: 'duration', needed: 4, attempted: 2, found: 2 });
    expect(r.verdict).toBe('partial');
  });

  it('does not read as on target when it is as long as another planned rep', () => {
    // 1000 m plus 400s at one pace. The merged lap has the 1000's length, but the jog
    // inside it drags its average off the band: an attempt, never a rep on target.
    const r = findPlannedEfforts(plan(rep({ durationValue: 1000 }), set(4, rep())), [
      warmup, merged(lap(400, 240), jog, lap(400, 240)), jog, lap(400, 240), jog, lap(400, 240),
    ]);
    expect(r.requirements.find(x => x.distanceM === 1000)).toMatchObject({ found: 0, paces: [276] });
    expect(r.requirements.find(x => x.distanceM === 400)).toMatchObject({ attempted: 2, found: 2 });
    expect(r.verdict).toBe('partial');
  });
});

describe("findPlannedEfforts — float recoveries of the rep's own length", () => {
  it("does not let a quick float take a rep's place", () => {
    // 285 s/km is inside the 25% slow-rep allowance, so on size and speed alone
    // each float could be a rep. The in-band laps have to be spent first.
    const r = findPlannedEfforts(
      plan(set(4, rep(), step({ type: 'recovery', durationValue: 400 }))),
      [warmup, ...[238, 240, 242, 244].flatMap(p => [lap(400, 285), lap(400, p)])],
    );
    expect(r.requirements[0]).toMatchObject({ needed: 4, attempted: 4, found: 4, paces: [238, 240, 242, 244] });
    expect(r.verdict).toBe('confirmed');
  });
});
