// Plan against actual, by kind of workout: what the five screens that grade a run say about it. One word when all five agree;
// otherwise every screen's own answer, so a change in any of them is seen here.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
vi.mock('@/lib/auth/self-or-staff', async (o) => (await import('./helpers/graded-run')).authMock(o as never));
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => g.reset());
const { km, min, times, workout, ran, set, byStep, byKm, watch } = g;

type Case = [name: string, steps: g.Step[], laps: g.Lap[], says: string, more?: g.Row, onWatch?: object];
const ON = '100 on_target';

const STEADY = [km('active', 12, [290, 300])];
const REPS = [km('warmup', 2, [330, 350]), times(6, km('interval', 1, [230, 236]), km('recovery', 0.4)), km('cooldown', 2, [330, 350])];
const reps = (n: number, sec: number, warm = 2) => [ran(warm, 338), ...set(n, ran(1, sec), ran(0.4, 410)), ran(2, 342)];
const REPS_KM = { distanceMinKm: 12.4 };
const WATCH = watch(['WARMUP', 2000, 340], ['ACTIVE', 1000, 233], ['RECOVERY', 400], [1, 6], ['COOLDOWN', 2000, 340]);
const watchReps = (n: number, sec: number) => [ran(2, 338, 0, 'WARMUP'), ...set(n, ran(1, sec, 1), ran(0.4, 410, 2, 'RECOVERY')), ...(n === 6 ? [ran(2, 342, 4, 'COOLDOWN')] : [])];
const LADDER = [km('warmup', 2), ...[[0.4, 215], [0.8, 222], [1.2, 228], [0.8, 222], [0.4, 215]].flatMap(([n, p], i) => [...(i ? [km('recovery', 0.4)] : []), km('interval', n, p)]), km('cooldown', 2)];
const ladder = (by: number) => [ran(2, 335), ran(0.4, 215 + by), ran(0.4, 400), ran(0.8, 222 + by), ran(0.4, 400), ran(1.2, 228 + by), ran(0.4, 400), ran(0.8, 222 + by), ran(0.4, 400), ran(0.4, 215 + by), ran(2, 340)];
const TEMPO = [km('warmup', 3, [320, 340]), km('active', 8, [250, 255]), km('cooldown', 2, [320, 340])];
const tempo = (sec: number) => [ran(3, 330), ran(8, sec), ran(2, 332)];
const TWO = [km('warmup', 2, [320, 340]), km('active', 5, 255), km('recovery', 1), km('active', 5, 245), km('cooldown', 2, [320, 340])];
const two = (first: number, second: number) => [ran(2, 330), ran(5, first), ran(1, 380), ran(5, second), ran(2, 330)];
const LONG = [km('active', 20)], RANGE = { distanceMinKm: 18, distanceMaxKm: 22 };
const EASY = [km('active', 10)];
const RACE = [km('warmup', 2), km('active', 10, 225), km('cooldown', 2)];

const FAMILIES: Record<string, Case[]> = {
  steady: [
    ['as asked', STEADY, byKm([ran(12, 295)]), ON],
    ['25 seconds fast', STEADY, byKm([ran(12, 270)]), '89 too_fast'],
    ['30 seconds slow', STEADY, byKm([ran(12, 325)]), '83 too_slow'],
    ['inside the ten seconds of allowance', STEADY, byKm([ran(12, 306)]), ON],
  ],
  repeats: [
    ['as asked, by the lap button', REPS, byStep(reps(6, 233)), ON, REPS_KM],
    ['as asked, by the watch', REPS, byStep(watchReps(6, 233)), ON, REPS_KM, WATCH],
    ['fast', REPS, byStep(reps(6, 212)), '86 too_fast', REPS_KM],
    ['slow', REPS, byStep(reps(6, 255)), '85 too_slow', REPS_KM],
    ['slow, by the watch: the same as by the lap button', REPS, byStep(watchReps(6, 255)), '85 too_slow', REPS_KM, WATCH],
    ['half of them fast and half slow', REPS, byStep([ran(2, 338), ...set(3, ran(1, 210), ran(0.4, 410)), ...set(3, ran(1, 258), ran(0.4, 410)), ran(2, 342)]), '80 mixed', REPS_KM],
    ['stopped after four of six', REPS, byStep(reps(4, 233)), '77 too_short', REPS_KM],
    ['a kilometre more of warm-up', REPS, byStep(reps(6, 233, 3)), ON, REPS_KM],
  ],
  ladder: [
    ['as asked', LADDER, byStep(ladder(0)), ON],
    ['20 seconds fast', LADDER, byStep(ladder(-20)), '77 too_fast'],
    ['20 seconds slow', LADDER, byStep(ladder(20)), '77 too_slow'],
    ['as asked, automatic laps', LADDER, byKm(ladder(0)), ON],
  ],
  tempo: [
    ['as asked', TEMPO, byStep(tempo(253)), ON],
    ['two parts, as asked', TWO, byStep(two(255, 245)), ON],
    ['two parts, the second 30 seconds slow', TWO, byStep(two(255, 275)), '90 too_slow'],
    ['stopped at the middle: too short to be matched', TEMPO, byKm([ran(3, 330), ran(4, 253)]), 'no score'],
    ['no warm-up, automatic laps', TEMPO, byKm(tempo(253).slice(1)), 'no score'],
  ],
  'long run of 18 to 22 km': [
    ['20', LONG, byKm([ran(20, 310)]), ON, RANGE],
    ['18.2, inside the range', LONG, byKm([ran(18.2, 310)]), ON, RANGE],
    ['21.8, inside the range', LONG, byKm([ran(21.8, 310)]), ON, RANGE],
    ['17', LONG, byKm([ran(17, 310)]), '94 too_short', RANGE],
    ['14', LONG, byKm([ran(14, 310)]), '57 too_short', RANGE],
    ['25', LONG, byKm([ran(25, 310)]), '76 too_long', RANGE],
  ],
  easy: [
    ['no pace asked', EASY, byKm([ran(10, 330)]), ON],
    ['no pace asked, run much slower', EASY, byKm([ran(10, 420)]), ON],
    ['by minutes', [min('active', 50)], byKm([ran(9, 332)]), ON],
  ],
  'optional and race': [
    ['optional, run as asked', STEADY, byKm([ran(12, 295)]), ON, { optional: true }],
    ['optional, run slowly: graded as any other', STEADY, byKm([ran(12, 325)]), '83 too_slow', { optional: true }],
    ['race with the warm-up', RACE, byStep([ran(2, 330), ran(10, 223), ran(2, 340)]), ON],
    ['the race by itself', [km('active', 10, 225)], byKm([ran(10, 223)]), ON],
  ],
};

const graded = async ([, steps, laps, , more, onWatch]: Case) => {
  g.plan([workout(2, 'אימון', steps, more)]);
  const id = g.run('2026-12-29T06:10', laps, onWatch ? { executed_workout: onWatch } : {});
  await g.sync();
  return g.verdict(id);
};

describe.each(Object.entries(FAMILIES))('%s', (_, cases) => {
  it.each(cases)('%s', async (...c) => { expect(await graded(c as Case)).toBe(c[3]); });
});

// What is not right today, held as it is. Mending any of these changes a score or a screen that people already see, so it waits for
// the owner; the test that breaks then is the list of what has moved.
const SPLIT = (score: string) => `feed + run page: ${score} | opened run + many runs + academy week: no score`;
const UNMATCHED = (score: string) => `feed + run page + academy week: ${score} | opened run + many runs: no score`;
const TODAY: Record<string, Case[]> = {
  'not matched for its length: two screens have no score': [
    ['steady, 8 of 12 km', STEADY, byKm([ran(8, 295)]), UNMATCHED('73 too_short')],
    ['steady, 15 of 12 km', STEADY, byKm([ran(15, 295)]), UNMATCHED('85 too_long')],
    ['easy, 5 km of 50 minutes', [min('active', 50)], byKm([ran(5, 332)]), UNMATCHED('39 too_short')],
  ],
  'tempo on automatic laps: only the feed and the run page score it (until row 180)': [
    ['as asked', TEMPO, byKm(tempo(253)), SPLIT(ON)],
    ['slow', TEMPO, byKm(tempo(280)), SPLIT('83 too_slow')],
    ['two parts, as asked', TWO, byKm(two(255, 245)), SPLIT(ON)],
    ['two parts, the second 30 seconds slow and not seen (until row 115)', TWO, byKm(two(255, 275)), SPLIT(ON)],
  ],
  'repeats run as asked and graded low': [
    ['automatic laps of a kilometre are taken for the kilometre repeats', REPS, byKm(reps(6, 233)), '58 too_slow', REPS_KM],
    ['no warm-up recorded: every lap is read as the step before it', REPS, byStep(reps(6, 233).slice(1)), '38 mixed', REPS_KM],
  ],
};
describe.each(Object.entries(TODAY))('today: %s', (_, cases) => {
  it.each(cases)('%s', async (...c) => { expect(await graded(c as Case)).toBe(c[3]); });
});
