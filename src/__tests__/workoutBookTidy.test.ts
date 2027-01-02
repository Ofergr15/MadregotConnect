import { describe, expect, it } from 'vitest';
import type { WorkoutStep } from '@/lib/ai/types';
import { ownName, tidyBook, tidyShelf, type ShelfEntry } from '@/lib/workouts/book-tidy';
import type { BookItem } from '@/lib/workouts/library-history';

/** The club shelf in order: a name and a kind by the main part, and one place for one workout. The cases are the ones the real weeks have. */

type S = Partial<WorkoutStep>;
const at = (pace: number | undefined): S => (pace ? { targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace } : { targetType: 'no_target' });
const m = (metres: number, pace?: number, more: S = {}): S => ({ type: 'interval', durationType: 'distance', durationValue: metres, ...at(pace), ...more });
const s = (sec: number, pace?: number, more: S = {}): S => ({ type: 'interval', durationType: 'time', durationValue: sec, ...at(pace), ...more });
const rest = (sec: number, notes = 'הליכה'): S => ({ type: 'rest', durationType: 'time', durationValue: sec, targetType: 'no_target', notes });
const set = (n: number, ...legs: S[]): S => ({ type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: n, repeatSteps: legs as WorkoutStep[] });
const open = (notes: string): S => ({ type: 'active', durationType: 'open', targetType: 'no_target', notes });
const warm = [m(2000, 300, { type: 'warmup' }), m(3000, 280, { type: 'warmup' }), rest(120), s(45, 220), s(45, 210), s(45, 200), rest(120), set(3, s(20, undefined, { notes: 'מתגברת' }), rest(40))];
const cool = m(2000, 300, { type: 'cooldown' });

let n = 0;
const item = (name: string, steps: S[], more: Partial<BookItem> & { about?: string } = {}): BookItem => {
  const { about, ...rows } = more;
  const on = more.plannedOn === undefined ? '2026-12-01' : more.plannedOn;
  return {
    id: `i${n++}`, name, type: 'easy', distanceKm: null, durationSec: null, group: 1, workout: { name, steps, ...(about ? { description: about } : {}) },
    sourcePlanId: 'p1', firstSeenAt: on, lastSeenAt: on, plannedOn: on, usedOn: on ? [on] : [], ...rows,
  };
};
const is = (steps: S[], name = 'שלישי', more = {}) => { const [t] = tidyBook([item(name, steps, more)]); return `${t.type}: ${t.name}`; };

describe('a name and a kind by the main part', () => {
  it.each<[string, string, S[], string, object?]>([
    ['repeats, without the warm-up that leads to them', 'intervals: 7 × 1 ק״מ', [...warm, set(7, m(1000, 200), rest(90)), cool], 'שלישי'],
    ['the same runs written as several sets are one', 'intervals: 20 × 500 מ׳', [...warm, ...[1, 2, 3, 4].flatMap(() => [set(4, m(500, 200), rest(60)), set(1, m(500, 190), rest(60))])], '4 × 500 מ׳'],
    ['two sets with a rest of their own stay two', 'intervals: 2 סטים של 8 × 2 דק׳', [...warm, set(8, s(120, 190), rest(75)), rest(300), set(8, s(120, 190), rest(90)), cool], 'שלישי'],
    ['a fast and a slower kilometre in turns', 'fartlek: 10 × (1 / 1 ק״מ)', [...warm, set(9, m(1000, 204), m(1000, 265, { type: 'rest' })), m(1000, 204), cool], 'שלישי'],
    ['easy and one fast minute in turns', 'fartlek: 7 × (9 / 1 דק׳)', [set(7, s(540, 300), s(60, 215))], 'חמישי'],
    ['three sets of a row', 'fartlek: פארטלק מונה מקוצר, 3 סטים של 90-60-30-15 שנ׳', [...warm, ...[1, 2, 3].flatMap(() => [...[90, 60, 30, 15].map((x) => set(2, s(x, 230), s(x, 200))), rest(180, 'ג׳וג')]), cool], 'שלישי', { about: 'פארטלק מונה מקוצר' }],
    ['blocks without a rest are a long run', 'long_run: 14 + 7 + 7 ק״מ', [...warm, m(14000, 250), m(7000, 240), m(7000, 230)], 'שישי - ארוכה'],
    ['one faster block of less than a long run', 'tempo: טמפו 5 ק״מ', [m(8000, 300, { type: 'active' }), m(5000, 245, { type: 'active' })], 'שני'],
    ['a long run with a block', 'long_run: ארוכה עם 15 ק״מ בקצב', [m(5000, 300, { type: 'active' }), m(15000, 255, { type: 'active' })], 'שני'],
    ['a few hills before an hour of work are not intervals', 'tempo: 15 עליות × 15 שנ׳ + 60 דק׳', [m(2000, 300, { type: 'warmup' }), set(15, s(15, undefined, { notes: 'עלייה' }), rest(60)), s(3600, 255, { type: 'active' })], 'ראשון'],
    ['a test', 'tempo: טסט 2 ק״מ', [...warm, m(2000, 200, { notes: 'test 2000 מ׳' })], 'שלישי'],
    ['an easy run as the coach wrote its length', 'easy: קל 45–65 דק׳', [open('45 – 65 דק׳ ריצה קלה')], 'שבת'],
    ['an easy run with strides', 'easy: קל 30 דק׳ + 6 מתגברות', [s(1800, 300, { type: 'active' }), set(6, s(20, undefined, { notes: 'מתגברת' }), rest(40, 'ג׳וג'))], 'יום חמישי'],
    ['strides that stand only in a note', 'easy: קל 30–40 דק׳ + 4–6 מתגברות', [s(1800, 300, { type: 'active', durationMaxValue: 2400 }), s(20, undefined, { notes: '4-6 מתגברות של 20 שניות' })], 'יום שני'],
    ['minutes that an old import kept as metres', 'easy: קל 70 דק׳', [m(4200, 300, { type: 'active', notes: '70 דקות 4:40-5:15' })], 'יום שני'],
    ['a long easy run', 'long_run: ארוכה 120 דק׳', [s(7200, undefined, { type: 'active', notes: '120 דק׳ ריצה קלה' })], '120 דק׳'],
    ['the coach\'s own name stays in front', 'long_run: ITALIAN MEDIO, 20 ק״מ', [m(2500, 300, { type: 'warmup' }), m(20000, 250, { type: 'active' })], 'יום שישי - ITALIAN MEDIO'],
    ['a workout whose main part is missing says so', 'easy: חסר החלק העיקרי', [...warm, cool], 'יום שישי'],
  ])('%s', (_what, said, steps, name, more) => { expect(is(steps, name, more)).toBe(said); });

  it('a name without its day', () => {
    expect(ownName('שלישי - ערב (אופציה)')).toBe('');
    expect(ownName('יום שישי - יער בן שמן')).toBe('יער בן שמן');
  });
});

describe('one workout, one place', () => {
  const easy = [open('45 – 65 דק׳ ריצה קלה')];

  it('the same easy run of other days is one workout with all its days, and the newest row stays in all its packs', () => {
    const packs = (day: string, on: string) => [1, 2, 3].map((group) => item(day, easy, { group, plannedOn: on, usedOn: [on], lastSeenAt: on }));
    const out = tidyBook([...packs('רביעי', '2026-12-30'), ...packs('שבת', '2027-01-02'), ...packs('חמישי', '2026-12-31')]);
    expect(out.map((i) => [i.name, i.group, i.plannedOn])).toEqual([1, 2, 3].map((g) => ['קל 45–65 דק׳', g, '2027-01-02']));
    expect(out[0].usedOn).toEqual(['2027-01-02', '2026-12-31', '2026-12-30']);
    expect(out[0].workout.name).toBe('קל 45–65 דק׳');
  });

  it('the packs of one workout are named and sorted as one, also when only one of them is fast enough', () => {
    const steps = (pace: number) => [m(8000, 320, { type: 'active' }), m(6000, pace, { type: 'active' })];
    const out = tidyBook([item('שני', steps(265), { group: 1 }), item('שני', steps(275), { group: 2 }), item('שני', steps(285), { group: 3 })]);
    expect(new Set(out.map((i) => `${i.type} ${i.name}`))).toEqual(new Set(['tempo טמפו 6 ק״מ']));
    expect(out).toHaveLength(3);
  });

  it('another pace is the same workout, and the coach\'s name is kept from whichever row has it', () => {
    const block = (pace: number) => [m(2500, 300, { type: 'warmup' }), m(20000, pace, { type: 'active' })];
    const out = tidyBook([item('שני', block(255), { plannedOn: '2026-11-16' }), item('יום שישי - ITALIAN MEDIO', block(250), { plannedOn: '2026-09-11' })]);
    expect(out.map((i) => i.name)).toEqual(['ITALIAN MEDIO, 20 ק״מ']);
  });

  it('two workouts of one name say what is different', () => {
    const reps = (r: number) => [...warm, set(6, m(1000, 200), rest(r)), cool];
    expect(tidyBook([item('שלישי', reps(60)), item('שלישי', reps(180))]).map((i) => i.name).sort()).toEqual(['6 × 1 ק״מ, 1 דק׳ מנוחה', '6 × 1 ק״מ, 3 דק׳ מנוחה']);
  });

  it('what was left of a week while it was being written is not a workout of the book', () => {
    const draft = item('שלישי', [...warm, set(2, s(90, 230), s(90, 200))], { plannedOn: null, usedOn: [], lastSeenAt: '2026-12-25', sourcePlanId: 'p1' });
    const other = item('שלישי', [...warm, set(5, s(90, 230), s(90, 200))], { plannedOn: null, usedOn: [], lastSeenAt: '2026-12-25', sourcePlanId: 'not-published' });
    const out = tidyBook([draft, other, item('שבת', easy)]);
    expect(out.map((i) => i.id)).not.toContain(draft.id);
    expect(out.map((i) => i.id)).toContain(other.id);
  });

  it('a warm-up by itself is left out', () => {
    expect(tidyBook([item('45 שנ׳', [m(2000, 280, { type: 'warmup' }), rest(120), s(45, 230), s(45, 220), s(45, 210)])])).toEqual([]);
  });

  it('a workout saved by hand is not touched and not joined', () => {
    const hand = item('ה-20 שלי', easy, { byHand: true });
    const out = tidyBook([hand, item('שבת', easy)]);
    expect(out).toHaveLength(2);
    expect(out.find((i) => i.id === hand.id)).toMatchObject(hand);
  });

  it('a workout that has a new version does not come back in an older day\'s row', () => {
    const over = item('שבת', easy, { plannedOn: '2026-12-26' });
    const older = item('רביעי', easy, { plannedOn: '2026-12-16' });
    const newer = item('חמישי', easy, { plannedOn: '2026-12-31' });
    expect(tidyBook([older], [over])).toEqual([]);
    expect(tidyBook([older, newer], [over]).map((i) => i.id)).toEqual([newer.id]);
  });

  it('reads steps that cannot be read without failing', () => {
    expect(() => tidyBook([item('שבת', []), { ...item('שבת', []), workout: { steps: 'x' } }, { ...item('שבת', []), workout: {} }])).not.toThrow();
  });
});

describe("the academy's shelf", () => {
  const entry = (id: string, steps: S[], more: Partial<ShelfEntry> = {}): ShelfEntry =>
    ({ id, scope: 'academy', ownerId: 'a', steps, useCount: 1, lastUsedAt: null, kindConfirmed: false, ...more });
  const pct = (x: S, fast: number, slow = fast): S => ({ ...x, targetType: 'pace', intensity: { fastPct: fast, slowPct: slow } } as S);
  const reps = [pct(m(2000, undefined, { type: 'warmup' }), 80, 72), set(7, pct(m(1000), 103, 101), rest(90)), pct(m(2000, undefined, { type: 'cooldown' }), 80, 72)];

  it('has the name, the type and the key of the same workout on the club shelf', () => {
    const [club] = tidyBook([item('שלישי', [...warm, set(7, m(1000, 200), rest(90)), cool])]);
    const own = tidyShelf([entry('x', reps)]).get('x');
    expect(own).toEqual({ key: club.mainKey, name: '7 × 1 ק״מ', type: 'intervals' });
  });
  it('the same workout twice is there once, the one used the most', () => {
    const out = tidyShelf([entry('x', reps), entry('y', reps, { useCount: 4 }), entry('mine', reps, { scope: 'mine' })]);
    expect([out.get('x')?.hidden, out.get('y')?.hidden, out.get('mine')?.hidden]).toEqual([true, undefined, undefined]);
  });
  it('what a person went over keeps its name and type, and stays', () => {
    const out = tidyShelf([entry('x', reps, { kindConfirmed: true }), entry('y', reps, { kindConfirmed: undefined }), entry('z', reps, { useCount: 9 })]);
    expect(Object.keys(out.get('x')!)).toEqual(['key']);
    expect(Object.keys(out.get('y')!)).toEqual(['key']);
    expect(out.get('z')?.hidden).toBe(true);
  });
  it('an entry with nothing to run is left out, and one that cannot be read does not fail', () => {
    expect(tidyShelf([entry('x', [])]).get('x')?.hidden).toBe(true);
    expect(() => tidyShelf([{ ...entry('x', []), steps: 'x' }])).not.toThrow();
  });
});
