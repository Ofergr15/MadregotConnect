import { describe, expect, it } from 'vitest';
import { readWorkout, shortStoredTitle, type WLap, type WStep } from '@/lib/run-analysis/workout';
import { likeWorkout } from '@/lib/run-analysis/similar';

/** The shapes of three real club workouts (Oct-Nov 2026); the numbers are made up. */
const lap = (wktStepIndex: number, distance: number, pace = 235, intensityType = 'ACTIVE'): WLap => ({ wktStepIndex, distance, duration: distance * pace / 1000, intensityType });
const step = (stepIndex: number, distanceM: number, intensity = 'ACTIVE'): WStep => ({ stepIndex, intensity, durationType: 'DISTANCE', distanceM });
const repeat = (stepIndex: number, iterations: number, repeatFrom: number): WStep => ({ stepIndex, iterations, repeatFrom });
const warm = [lap(0, 1000, 290, 'WARMUP'), lap(0, 1000, 280, 'WARMUP')], warmStep = step(0, 2000, 'WARMUP');
const rounds = (n: number, kids: number[], m: number) => Array.from({ length: n }, () => kids.map((k) => lap(k, m))).flat();
const read = (laps: WLap[], steps: WStep[]) => readWorkout([...warm, ...laps], { steps: [warmStep, ...steps] }, 0)!;

const ladder = () => read([...rounds(4, [1, 2, 3, 4, 5, 6], 1000), lap(8, 1000, 290, 'RECOVERY')],
  [1, 2, 3, 4, 5, 6].map((i) => step(i, 1000)).concat(repeat(7, 4, 1), step(8, 1000, 'RECOVERY')));
const floats = () => read([...rounds(17, [1, 2], 500), lap(4, 1000, 295)], [step(1, 500), step(2, 500), repeat(3, 17, 1), step(4, 1000)]);
const rested = (n: number, m: number) => read(Array.from({ length: n }, () => [lap(1, m), lap(2, 200, 400, 'RECOVERY')]).flat(),
  [step(1, m), step(2, 200, 'RECOVERY'), repeat(3, n, 1)]);

describe('a continuous workout is named by its rounds', () => {
  it('four rounds of six 1 km steps', () => {
    const w = ladder();
    expect(w.title).toBe('4 × 6 ק״מ');
    expect(w.reps).toHaveLength(24);
  });
  it('500 fast, 500 easy: the pieces are the work, not the easy kilometre after them', () => {
    const w = floats();
    expect(w.title).toBe('17 × 1 ק״מ');
    expect(w.reps).toHaveLength(34);
    expect(w.avgPace).toBe(236);
  });
  it('is never empty when only short pieces ran', () => {
    const w = read(rounds(10, [1, 2], 500), [step(1, 500), step(2, 500), repeat(3, 10, 1)]);
    expect(w.title).toBe('10 × 1 ק״מ');
    expect(w.avgPace).toBe(236);
  });
  it('a round cut short still counts, the seconds of a late press do not', () => {
    const w = read([...rounds(6, [1, 2], 1000), lap(1, 654), lap(2, 1000), lap(1, 9)], [step(1, 1000), step(2, 1000), repeat(3, 8, 1)]);
    expect(w.title).toBe('7 × 2 ק״מ');
  });
  it('different blocks keep the club name, a long list is its distance', () => {
    expect(read([lap(1, 14000), lap(2, 7000), lap(3, 7000)], [step(1, 14000), step(2, 7000), step(3, 7000)]).title).toBe('14 + 7 + 7 ק״מ');
    expect(read(rounds(1, [1, 2, 3, 4, 5, 6], 1000), [1, 2, 3, 4, 5, 6].map((i) => step(i, 1000))).title).toBe('6 × 1 ק״מ');
    expect(read([1, 2, 1.5, 3, 1, 2].map((k, i) => lap(i + 1, k * 1000)), [1, 2, 1.5, 3, 1, 2].map((k, i) => step(i + 1, k * 1000))).title).toBe('10.5 ק״מ');
  });
  it('repeats with a rest are as before', () => expect(rested(8, 1000).title).toBe('8 × 1000'));
});

describe('workouts like this one', () => {
  it('a run with no rests is not like repeats of the same first kilometre', () => {
    expect(likeWorkout(rested(8, 1000), ladder())).toBe(false);
    expect(likeWorkout(rested(8, 1000), floats())).toBe(false);
    expect(likeWorkout(ladder(), rested(8, 1000))).toBe(false);
  });
  it('the same length of a round and about the same work is', () => {
    expect(likeWorkout(rested(8, 1000), rested(6, 1200))).toBe(true);
    expect(likeWorkout(rested(8, 1000), rested(20, 1000))).toBe(false);
    expect(likeWorkout(ladder(), ladder())).toBe(true);
  });
});

describe('names stored before', () => {
  it('a long chain is its distance, an empty one is nothing, the rest stays', () => {
    expect(shortStoredTitle(`${Array(15).fill('1').join(' + ')} ק״מ`)).toBe('15 ק״מ');
    expect(shortStoredTitle(' ק״מ')).toBeNull();
    for (const t of ['4 + 8 + 4 + 1 ק״מ', '10 × 1600', '2 × 7K']) expect(shortStoredTitle(t)).toBe(t);
  });
});
