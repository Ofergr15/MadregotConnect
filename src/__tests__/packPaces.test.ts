// "3:50" is written both when all three packs run it and when only pack 1 has a pace. `packPaces` says which.
import { describe, expect, it } from 'vitest';
import { buildPacksNumbers } from '@/lib/coach/packs-numbers';
import { buildOverview } from '@/lib/coach/packs-overview';

type Row = Record<string, unknown>;
const WEEK = '2026-12-20';
const at = (min: number, max = min) => ({ min, max });
const NONE = { min: null, max: null };
const paced = (sec: number, more: Row = {}): Row => ({ type: 'interval', targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec, ...more });
const rest: Row = { type: 'recovery', targetType: 'no_target' };
const warmUp: Row = { type: 'warmup', targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 315 };
const day = (steps: Row[], more: Row = {}): Row => ({ dayOfWeek: 2, name: 'Tempo', steps, ...more });
const oneList = (...workouts: Row[]) => ({ workouts });
const perPack = (a?: Row[], b?: Row[], c?: Row[]) => Object.fromEntries([a, b, c].map((w, i) => [`group${i + 1}`, w ? { workouts: w } : {}]));

const GROUPS = [{ id: 'g1', name: 'SUB 2:30' }, { id: 'g2', name: 'Group B - SUB 2:35' }, { id: 'g3', name: 'Group C - SUB 2:45' }];
const coach = (stored: unknown) => buildOverview({ weekStart: WEEK, plan: { id: 'p', parsed_workouts: stored }, groups: GROUPS, memberCounts: new Map() });
const manager = (stored: unknown) => buildPacksNumbers({ weekStart: WEEK, today: WEEK, plan: { parsed_workouts: stored }, packs: GROUPS.map((g) => ({ name: g.name, week: null })) });
/** The only step's two texts, the same in the coaches' and the managers' answer. */
const only = (stored: unknown) => {
  const [a, b] = [coach(stored).days[0], manager(stored).days[0]];
  expect(b.packPaces).toEqual(a.packPaces);
  expect(b.steps.map((s) => s.packPaces)).toEqual(a.steps.map((s) => s.packPaces));
  expect(a.packPaces).toEqual(a.steps[0].packPaces);
  return [a.steps[0].paceText, a.steps[0].packPaces];
};

describe('a week kept as one list', () => {
  it.each<[string, Row, string | null, Array<string | null>]>([
    ['no pace written for packs 2 and 3: all run pack 1\'s', paced(230), '3:50', ['3:50', '3:50', '3:50']],
    ['the reader\'s empty values mean nothing was written', paced(230, { group2Pace: NONE, group3Pace: NONE }), '3:50', ['3:50', '3:50', '3:50']],
    ['each its own', paced(210, { group2Pace: at(220), group3Pace: at(230) }), '3:30 (3:40) ((3:50))', ['3:30', '3:40', '3:50']],
    ['only pack 3 is written: pack 2 runs as pack 1', paced(230, { group3Pace: at(250) }), '3:50 ((4:10))', ['3:50', '3:50', '4:10']],
    ['the paces of packs 2 and 3 only in the note', paced(210, { notes: '3:30 (3:40) ((3:50))' }), '3:30', ['3:30', '3:40', '3:50']],
    ['all three only in the note', { type: 'interval', targetType: 'pace', notes: 'tempo 3:30 (3:40) ((3:50))' }, null, ['3:30', '3:40', '3:50']],
    ['pack 3\'s can\'t be read', paced(210, { group2Pace: at(220), notes: '3:30 (3:40) ((4:75))' }), '3:30 (3:40)', ['3:30', '3:40', null]],
    ['pack 1 has none, pack 2 has', { ...rest, group2Pace: at(240) }, null, [null, '4:00', null]],
    ['a range', warmUp, '4:40–5:15', ['4:40–5:15', '4:40–5:15', '4:40–5:15']],
    ['a recovery', rest, null, [null, null, null]],
  ])('%s', (_, step, paceText, packPaces) => {
    expect(only(oneList(day([step])))).toEqual([paceText, packPaces]);
  });

  it('a pack\'s own day says it too: its paceText is everybody\'s', () => {
    const week = oneList(day([paced(230, { group3Pace: at(250) })]));
    for (const p of [...coach(week).packs, ...manager(week).packs]) expect(p.days[0]).toMatchObject({ paceText: '3:50 ((4:10))', packPaces: ['3:50', '3:50', '4:10'] });
  });
});

describe('a week kept per pack', () => {
  const one = (...paces: Array<Row>) => perPack(...paces.map((s) => [day([s])]));
  it.each<[string, unknown, string | null, Array<string | null>]>([
    ['the same for all', one(paced(230), paced(230), paced(230)), '3:50', ['3:50', '3:50', '3:50']],
    ['only pack 1 has a pace', one(paced(230), rest, rest), '3:50', ['3:50', null, null]],
    ['pack 2 has none and pack 3 has', one(paced(230), rest, paced(250)), '3:50', ['3:50', null, '4:10']],
    ['pack 1 has none', one(rest, paced(240), paced(250)), null, [null, '4:00', '4:10']],
    ['pack 2\'s is only in its note', one(paced(230), { type: 'interval', targetType: 'pace', notes: '4:00' }, paced(250)), '3:50', ['3:50', '4:00', '4:10']],
    ['a clock in a note that is the time of the rep', one(paced(230), { type: 'interval', targetType: 'pace', notes: '1:20' }, paced(250)), '3:50', ['3:50', null, '4:10']],
    ['packs 2 and 3 have no list: they run the one there is', perPack([day([paced(230)])]), '3:50', ['3:50', '3:50', '3:50']],
    ['pack 3\'s week is not written', perPack([day([paced(230)])], [day([paced(240)])], []), '3:50', ['3:50', '4:00', null]],
    ['pack 2 doesn\'t have the session', perPack([day([paced(230)])], [day([paced(300)], { dayOfWeek: 4 })], [day([paced(250)])]), '3:50', ['3:50', null, '4:10']],
  ])('%s', (_, stored, paceText, packPaces) => {
    expect(only(stored)).toEqual([paceText, packPaces]);
  });

  it('two sessions in a day, in another order in pack 2: each beside its own', () => {
    const [a, b] = [(s: number) => day([paced(s)], { name: 'Morning' }), (s: number) => day([paced(s)], { name: 'Evening' })];
    const { days } = coach(perPack([a(230), b(300)], [b(310), a(240)], [a(250), b(320)]));
    expect(days.map((d) => [d.name, d.packPaces])).toEqual([['Morning', ['3:50', '4:00', '4:10']], ['Evening', ['5:00', '5:10', '5:20']]]);
  });

  it('a pack with other steps: the day says each pack\'s paces, a step doesn\'t guess', () => {
    const week = perPack([day([warmUp, paced(230)])], [day([paced(240)])], [day([warmUp, paced(250)])]);
    for (const d of [coach(week).days[0], manager(week).days[0]]) {
      expect(d.packPaces).toEqual(['4:40–5:15 · 3:50', '4:00', '4:40–5:15 · 4:10']);
      expect(d.steps.map((s) => s.packPaces)).toEqual([undefined, undefined]);
    }
  });

  it('which session is the same one can\'t be told: nothing is said', () => {
    const week = perPack([day([paced(230)])], [day([paced(240)], { name: 'A' }), day([paced(300)], { name: 'B' })], [day([paced(250)])]);
    const [d] = coach(week).days;
    expect([d.paceText, d.packPaces, d.steps[0].packPaces]).toEqual(['3:50', undefined, undefined]);
  });

  it('a pack\'s own day: the three packs\', in the same order', () => {
    const week = one(paced(230), rest, paced(250));
    for (const p of [...coach(week).packs, ...manager(week).packs]) expect(p.days[0].packPaces).toEqual(['3:50', null, '4:10']);
    expect(manager(week).packs[1].days[0].steps[0]).toEqual({ name: 'recovery', paceText: null, packPaces: ['3:50', null, '4:10'] });
  });
});

it('a whole day: a warm-up for all, a repeat with a rest in it; each pace once, in order', () => {
  const steps = (work: Row) => [warmUp, { type: 'repeat', repeatCount: 4, repeatSteps: [work, rest] }, warmUp];
  const all = '4:40–5:15';
  for (const week of [oneList(day(steps(paced(210, { group2Pace: at(220), group3Pace: at(230) })))), perPack(...[210, 220, 230].map((s) => [day(steps(paced(s)))]))]) {
    const [d] = coach(week).days;
    expect(d.packPaces).toEqual([`${all} · 3:30`, `${all} · 3:40`, `${all} · 3:50`]);
    expect(d.steps.map((s) => s.packPaces)).toEqual([[all, all, all], ['3:30', '3:40', '3:50'], [null, null, null], [all, all, all]]);
  }
});

describe('the fourth pack\'s own pace, the triple bracket of the note', () => {
  const four = [...GROUPS, { id: 'g4', name: 'דבוקה 4' }];
  const answers = (stored: unknown) => [
    buildOverview({ weekStart: WEEK, plan: { id: 'p', parsed_workouts: stored }, groups: four, memberCounts: new Map() }),
    buildPacksNumbers({ weekStart: WEEK, today: WEEK, plan: { parsed_workouts: stored }, packs: four.map((g) => ({ name: g.name, week: null })) }),
  ];
  const note = (n: string) => ({ notes: `${n} (((4:00)))` });
  const numbers = { group2Pace: at(220), group3Pace: at(230) };
  const weeks: Array<[string, unknown]> = [
    ['one list', oneList(day([warmUp, paced(210, { ...numbers, ...note('3:30 (3:40) ((3:50))') }), rest]))],
    ['a list per pack', perPack([day([warmUp, paced(210, note('3:30')), rest])], [day([warmUp, paced(220, note('3:40')), rest])], [day([warmUp, paced(230, note('3:50')), rest])])],
  ];
  it.each(weeks)('%s: beside the three, and on the fourth pack\'s own day', (_, stored) => {
    for (const a of answers(stored)) {
      const d = a.days[0];
      expect(d.packPaces).toEqual(['4:40–5:15 · 3:30', '4:40–5:15 · 3:40', '4:40–5:15 · 3:50']); // three: an installed app reads exactly three
      expect(d.fourthPace).toBe('4:40–5:15 · 4:00');
      expect(d.steps.map((s) => s.fourthPace)).toEqual([undefined, '4:00', undefined]);
      expect(a.packs[3].index).toBe(4);
      expect(a.packs[3].days[0]).toMatchObject({ paceText: '4:40–5:15 · 4:00' });
      expect(a.packs[3].days[0].packPaces).toBeUndefined();
    }
    expect((answers(stored)[1].packs[3].days[0] as { steps: Array<{ paceText: string | null }> }).steps.map((s) => s.paceText)).toEqual(['4:40–5:15', '4:00', null]);
  });

  it('none is written: no field, and the fourth pack runs pack 3\'s', () => {
    for (const n of ['3:30 (3:40) ((3:50))', '3:30 (3:40) ((3:50)) (((4:75)))']) {
      for (const a of answers(oneList(day([paced(210, { ...numbers, notes: n })])))) {
        expect(a.days[0]).not.toHaveProperty('fourthPace');
        expect(a.packs[3].days[0].paceText).toBe('3:50');
      }
    }
  });
});
