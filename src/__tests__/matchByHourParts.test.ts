import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { matchActivityParts } from '@/lib/plans/activity-matcher';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/** `match_by_hour`: a morning session that was saved in parts (a warm-up, a main part, a cool-down) beside an evening one. */
type Row = [string | undefined, number];
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const day = (list: Row[]) => (normalizeParsedWorkouts({
  workouts: list.map(([partKind, km], i) => ({ dayOfWeek: 2, name: `run ${i}`, partKind, partIndex: i + 1, steps: [step(km * 1000)] })),
}) as unknown as { workouts: ParsedWorkout[] }).workouts;
const run = (id: string, hour: string, km: number) => ({ id, start_time: `2026-12-29T${hour}:00Z`, distance: km * 1000, activity_name: 'Run' });
const who = (runs: ReturnType<typeof run>[], list: Row[], byHour = true) => {
  const plan = day(list);
  return Object.fromEntries(matchActivityParts(runs, plan, 45, { week: plan, byHour }).map((m) => [m.activityId, plan.findIndex((w) => w.workoutKey === m.workoutKey)]));
};

describe('a morning in parts and an evening', () => {
  const parts: Row[] = [['warmup', 2], ['main', 8], ['evening', 8]];
  it('an evening run is the evening one, and before the switch it was the main part', () => {
    expect(who([run('pm', '18:30', 8)], parts, false)).toEqual({ pm: 1 });
    expect(who([run('pm', '18:30', 8)], parts)).toEqual({ pm: 2 });
  });
  it('a morning run stays the main part, and a short one the warm-up', () => {
    expect(who([run('am', '06:00', 8)], parts)).toEqual({ am: 1 });
    expect(who([run('w', '06:00', 2), run('am', '06:20', 8), run('pm', '19:00', 8)], parts)).toEqual({ w: 0, am: 1, pm: 2 });
  });
  it('with a test and a cool-down too', () => {
    expect(who([run('pm', '18:30', 8)], [['warmup', 2], ['test', 3], ['main', 8], ['cooldown', 1], ['evening', 8]])).toEqual({ pm: 4 });
  });
  it('the evening in parts, after a morning one', () => {
    expect(who([run('pm', '18:30', 8)], [['morning', 8], ['warmup', 2], ['main', 8]])).toEqual({ pm: 2 });
  });
  it('the length still says more than the hour', () => {
    expect(who([run('pm', '19:00', 10)], [['warmup', 2], ['main', 10], ['evening', 8]])).toEqual({ pm: 1 });
  });
  it('the middle of the day says nothing', () => {
    expect(who([run('noon', '13:00', 8)], parts)).toEqual({ noon: 1 });
  });
});

describe('the whole morning in one recording', () => {
  const list: Row[] = [['warmup', 2], ['main', 6], ['evening', 8]];
  it('is not the evening one that is as long, and before the switch it was', () => {
    expect(who([run('am', '06:00', 8)], list, false)).toEqual({ am: 2 });
    expect(who([run('am', '06:00', 8)], list)).toEqual({});
  });
  it('both sessions run: the evening one has its own run', () => {
    expect(who([run('am', '06:00', 8), run('pm', '18:30', 8)], list)).toEqual({ pm: 2 });
  });
  it('an evening run of that length is the evening one', () => {
    expect(who([run('pm', '18:30', 8)], list)).toEqual({ pm: 2 });
  });
  it('in the middle of the day nobody knows which', () => {
    expect(who([run('noon', '13:00', 8)], list)).toEqual({});
    // A main part of 7 is near enough to 8 to be matched: still nobody knows.
    expect(who([run('noon', '13:00', 8)], [['warmup', 1], ['main', 7], ['evening', 8]])).toEqual({});
  });
  it('the parts in recordings of their own: each its part', () => {
    expect(who([run('w', '06:00', 2), run('am', '06:20', 6), run('pm', '18:30', 8)], list)).toEqual({ w: 0, am: 1, pm: 2 });
  });
  it('a run of the main part alone is still the main part', () => {
    expect(who([run('am', '06:00', 6)], list)).toEqual({ am: 1 });
  });
  it('an evening in parts, in one recording, is not the morning', () => {
    const later: Row[] = [['morning', 8], ['warmup', 2], ['main', 6]];
    expect(who([run('pm', '18:30', 8)], later, false)).toEqual({ pm: 0 });
    expect(who([run('pm', '18:30', 8)], later)).toEqual({});
    expect(who([run('am', '06:00', 8)], later)).toEqual({ am: 0 });
  });
  it('is not moved to another day that asks for as much', () => {
    const plan = (next: number) => [...day([['warmup', 3], ['main', 8], ['evening', 6]]), ...day([['single', 11]]).map((w) => ({ ...w, dayOfWeek: next, workoutKey: `day-${next}-part-1-single` }))];
    const keys = (next: number, km: number, byHour: boolean) => matchActivityParts([run('am', '06:00', km)], plan(next), 45, { week: plan(next), byHour }).map((m) => m.workoutKey);
    for (const next of [3, 4]) {
      expect(keys(next, 11, false)).toEqual([`day-${next}-part-1-single`]);
      expect(keys(next, 11, true)).toEqual([]);
    }
  });
});

describe('a day that can be read in two ways: as before the switch', () => {
  const unclear: Record<string, Row[]> = {
    'two mains and an evening': [['main', 8], ['main', 8], ['evening', 8]],
    'a cool-down after the evening': [['warmup', 2], ['main', 8], ['evening', 8], ['cooldown', 2]],
    'an evening between the parts': [['warmup', 2], ['evening', 8], ['main', 8]],
    'two mornings and an evening': [['morning', 8], ['morning', 8], ['evening', 8]],
    'a warm-up alone': [['warmup', 8], ['evening', 8]],
    'one practice in parts': [['warmup', 2], ['main', 8], ['cooldown', 2]],
  };
  for (const [name, list] of Object.entries(unclear)) {
    it(name, () => {
      for (const km of [2, 8]) for (const hour of ['06:00', '18:30']) expect(who([run('a', hour, km)], list)).toEqual(who([run('a', hour, km)], list, false));
    });
  }
});

/** Worked out on all-srv-34 03ad8fd15, before the parts: these two numbers are the same there. */
describe('nothing else moves', () => {
  const KINDS = [undefined, 'single', 'main', 'warmup', 'test', 'cooldown', 'morning', 'evening'];
  const runs = [[run('a', '06:00', 8)], [run('a', '18:30', 8)], [run('a', '18:30', 7)], [run('a', '06:00', 6), run('b', '18:30', 8)]];
  const print = (days: Row[][], byHour: boolean) => createHash('sha1')
    .update(JSON.stringify(days.map((d) => runs.map((r) => matchActivityParts(r, day(d), 45, { week: day(d), byHour }))))).digest('hex').slice(0, 16);
  const two = KINDS.flatMap((a) => KINDS.map((b): Row[] => [[a, 8], [b, 7]]));
  const three = KINDS.flatMap((a) => KINDS.flatMap((b) => KINDS.map((c): Row[] => [[a, 2], [b, 8], [c, 7]])));
  it('off: every day of two and of three', () => { expect(print([...two, ...three], false)).toBe('40938c5e9b62c97d'); });
  it('on: every day of two', () => { expect(print(two, true)).toBe('1768d08ebad10f19'); });
});
