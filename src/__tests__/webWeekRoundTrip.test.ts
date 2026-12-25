import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { GroupedWeeklyPlans, ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { applyUnifiedEditsToGroups, openStoredWeek, putWorkout } from '@/lib/ai/splitGroups';
import { PackStepsDiffer } from '@/lib/plans/carry-steps';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { duplicateStep, insertAt, moveStep, newId, originsOf, removeStep, stripIds, unwrapRepeat, withIds, type DraftStep, type StepOrigin } from '@/lib/plans/step-tree';
import { stripAnnotations } from '@/lib/plan-builder/provenance';
import { rowsToWorkouts, workoutsToRows } from '@/lib/web-admin/plan-table';

// A stored week opened on the website and saved comes back as it was: what the coach did not touch
// is not changed, not lost and not another pack's. Both doors: the planner page (three lists, one per
// pack) and the workouts table (one list).

const st = (s: Partial<WorkoutStep> & Record<string, unknown>): WorkoutStep => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target', ...s }) as WorkoutStep;
const pace = (a: number, b = a) => ({ targetType: 'pace' as const, targetPaceMinPerKm: a, targetPaceMaxPerKm: b });
const rep = (n: number, ...steps: WorkoutStep[]) => st({ type: 'interval', durationType: 'open', durationValue: undefined, repeatCount: n, repeatSteps: steps.map((s, i) => ({ ...s, order: i + 1 })) });
const wo = (dayOfWeek: number, name: string, steps: WorkoutStep[], x: Record<string, unknown> = {}): ParsedWorkout => ({ dayOfWeek, name, steps: steps.map((s, i) => ({ ...s, order: i + 1 })), ...x }) as ParsedWorkout;
/** The day the coach edits; everything else in the week is "not touched". */
const touched = () => wo(0, 'ראשון', [st({ durationValue: 8000 })]);

/** One step per case, as pack n (1..3) has it. */
const STEPS: Record<string, (n: number) => WorkoutStep> = {
  'one pace': () => st(pace(300, 330)),
  'a pace per pack': (n) => st({ ...pace(200 + n * 10), notes: `3:${20 + n * 10}` }),
  'a pace per pack, words in the note': (n) => st({ ...pace(200 + n * 10), notes: `3:${20 + n * 10} קל` }),
  'words of its own per pack': (n) => st({ ...pace(200 + n * 10), notes: ['חזק', 'בינוני', 'קל'][n - 1] }),
  'only the slow end': (n) => st({ targetType: 'pace', targetPaceMaxPerKm: 300 + n * 10 }),
  'one pack without a pace': (n) => st(n === 2 ? {} : pace(200 + n * 10)),
  'heart rate': () => st({ targetType: 'heart_rate', targetHrMinPct: 80, targetHrMaxPct: 85 }),
  'heart rate per pack': (n) => st({ targetType: 'heart_rate', targetHrMinPct: 80 - n, targetHrMaxPct: 85 - n }),
  'a zone': () => st({ targetType: 'pace', targetZone: 'easy' }),
  'a zone per pack': (n) => st({ targetType: 'pace', targetZone: ['tempo', 'threshold', 'easy'][n - 1] }),
  'a time range': () => st({ durationType: 'time', durationValue: 2400, durationMaxValue: 3000, notes: '40-50 דק׳' }),
  'seconds': () => st({ durationType: 'time', durationValue: 3661 }),
  'short metres': () => st({ durationValue: 80 }),
  'odd metres': () => st({ durationValue: 21097 }),
  'lap button': () => st({ durationType: 'open', durationValue: undefined, notes: 'עד הסיבוב' }),
  'a repeat with a jog that has a note': (n) => rep(6, st({ type: 'interval', durationValue: 400, ...pace(200 + n * 5) }), st({ type: 'rest', durationType: 'time', durationValue: 90, notes: 'הליכה' })),
  'a repeat inside a repeat': (n) => rep(3, rep(4, st({ type: 'interval', durationValue: 200, ...pace(190 + n * 5) }), st({ type: 'recovery', durationValue: 200 })), st({ type: 'rest', durationType: 'time', durationValue: 180 })),
  'other reps per pack': (n) => rep(9 - n, st({ type: 'interval', durationValue: 1000, ...pace(200 + n * 10) }), st({ type: 'rest', durationType: 'time', durationValue: 60 })),
  'other distance per pack': (n) => st({ durationValue: 12000 - n * 2000, ...pace(280 + n * 10) }),
  'a field nobody knows': (n) => st({ ...pace(200 + n * 10), futureField: { a: n } }),
};
const same = (a: unknown, b: unknown) => expect(JSON.parse(JSON.stringify(a))).toEqual(JSON.parse(JSON.stringify(b)));

// ── the planner page, as it opens a week and as it saves one edited session ──────────────────────
const open = (stored: unknown) => openStoredWeek(stored as GroupedWeeklyPlans);
const editor = (w: ParsedWorkout, x: Partial<ParsedWorkout>): ParsedWorkout => ({ ...w, ...x, steps: stripIds(withIds(x.steps ?? w.steps)) });
const planner = (stored: unknown, i: number, x: Partial<ParsedWorkout> = { name: 'שם חדש' }, origins?: StepOrigin[]) => {
  const { grouped, one } = open(stored);
  const workouts = putWorkout(one.workouts, i, editor(one.workouts[i] ?? wo(6, '', []), x));
  return normalizeParsedWorkouts(applyUnifiedEditsToGroups(grouped, { ...one, workouts }, one, { index: i, origins })) as unknown as Record<string, ParsedWeeklyPlan>;
};
const three = (f: (n: number) => ParsedWorkout[]) => normalizeParsedWorkouts({ group1: { workouts: f(1) }, group2: { workouts: f(2) }, group3: { workouts: f(3) } });

describe('planner page: another day is edited', () => {
  it.each(Object.keys(STEPS))('%s', (k) => {
    const stored = three((n) => [touched(), wo(2, 'שלישי', [st({ type: 'warmup', durationValue: 2000 }), STEPS[k](n)])]);
    const out = planner(stored, 0);
    for (const g of ['group1', 'group2', 'group3'] as const) same(out[g].workouts[1], stored[g].workouts[1]);
  });
  it.each(Object.keys(STEPS))('%s, and only the name of this same session', (k) => {
    const stored = three((n) => [touched(), wo(2, 'שלישי', [STEPS[k](n)])]);
    const out = planner(stored, 1);
    for (const g of ['group1', 'group2', 'group3'] as const) expect(JSON.parse(JSON.stringify(out[g].workouts[1].steps))[0]).toMatchObject(JSON.parse(JSON.stringify({ ...stored[g].workouts[1].steps[0], ...(stored[g].workouts[1].steps[0].repeatSteps ? { type: undefined, durationType: undefined, durationValue: undefined } : {}) })));
  });
  it('a pack with more steps, or fewer', () => {
    const stored = three((n) => [touched(), wo(2, 'שלישי', Array.from({ length: n === 2 ? 3 : n === 3 ? 1 : 2 }, (_, i) => st({ durationValue: 1000 * (i + n) })))]);
    const out = planner(stored, 0);
    for (const g of ['group2', 'group3'] as const) same(out[g].workouts[1].steps, stored[g].workouts[1].steps);
  });
  it('a pack with a session of its own, and one without a session the others have', () => {
    const stored = three((n) => [touched(), ...(n === 3 ? [] : [wo(1, 'שני', [st({ durationValue: 6000 })])]), wo(3, 'רביעי', [st({ durationValue: 7000 })]), ...(n === 2 ? [wo(5, 'שישי', [st({ durationValue: 9000 })])] : [])]);
    const out = planner(stored, 0);
    for (const g of ['group1', 'group2', 'group3'] as const) same(out[g].workouts.slice(1), stored[g].workouts.slice(1));
  });
  it('two workouts a day, optional, rest days, session fields nobody knows, and each pack\'s own words', () => {
    const stored = three((n) => [touched(),
      wo(2, 'בוקר', [st({})], { description: `דבוקה ${n}`, futureField: n, clipboardImageUrl: `u${n}`, clipboardText: `t${n}` }),
      wo(2, 'ערב - אופציה', [st({ durationValue: 4000 })], { optional: true, workoutName: 'ערב' }),
      wo(4, 'מנוחה', [])]);
    const out = planner(stored, 0);
    for (const g of ['group1', 'group2', 'group3'] as const) same(out[g].workouts.slice(1), stored[g].workouts.slice(1));
  });
  it('a rest day stored without a list of steps', () => {
    const rest = { dayOfWeek: 4, name: 'מנוחה' } as ParsedWorkout;
    const out = planner({ group1: { workouts: [touched(), rest] }, group2: { workouts: [touched(), rest] }, group3: { workouts: [touched(), { ...rest, description: 'x' }] } }, 0);
    expect(out.group1.workouts).toHaveLength(2);
  });
  it('fields on the week and on a pack\'s list', () => {
    const stored = { ...three(() => [touched()]), manual: true, dailyDistances: [1] } as Record<string, unknown>;
    (stored.group2 as Record<string, unknown>).title = 'דבוקה 2';
    const out = planner(stored, 0) as Record<string, unknown>;
    expect(out).toMatchObject({ manual: true, dailyDistances: [1], group2: { title: 'דבוקה 2' } });
  });
  it('a week stored as one list keeps its own fields', () => {
    expect(planner({ workouts: [touched()], manual: true }, 0)).toMatchObject({ manual: true });
  });
  it('a fix of the import follows its step when the step moves', () => {
    const fix = (p: number) => ({ code: 'timeRange' as const, stepPath: [p], fromSec: 2400, toSec: { min: 2400, max: 3000 } });
    const stored = three(() => [wo(0, 'א', [STEPS['a time range'](1), st({})], { autoFixes: [fix(0)] })]);
    const { grouped, one } = open(stored);
    const w = one.workouts[0];
    const out = applyUnifiedEditsToGroups(grouped, { workouts: [{ ...w, steps: [w.steps[1], w.steps[0]], autoFixes: [fix(1)] }] });
    for (const g of [out.group1, out.group2, out.group3]) expect(g.workouts[0].autoFixes).toEqual([fix(1)]);
  });
});

describe('planner page: steps are edited', () => {
  const packs = ['group1', 'group2', 'group3'] as const;
  /** The first session, edited by the editor's own moves: its steps keep their ids, so each one is known. */
  const edit = (f: (n: number) => WorkoutStep[], change: (steps: DraftStep[]) => (DraftStep | WorkoutStep)[]) => {
    const stored = three((n) => [wo(0, 'א', f(n))]);
    const base = withIds(open(stored).one.workouts[0].steps);
    const steps = change(base).map((s) => ('_id' in s ? s : { ...s, _id: newId() })) as DraftStep[];
    return planner(stored, 0, { steps: stripIds(steps) }, originsOf(base, steps));
  };
  const lengths = (out: Record<string, ParsedWeeklyPlan>, g: string) => out[g].workouts[0].steps.map((s) => (s.repeatSteps ? s.repeatSteps.map((c) => c.durationValue) : s.durationValue));
  const warm = (n: number) => [st({ type: 'warmup', durationValue: 2000, notes: ['א', 'ב', 'ג'][n - 1] }), st({ ...pace(200 + n * 10), futureField: n })];
  it('a new length reaches all packs, and the rest of each step stays its own', () => {
    const out = edit(warm, ([a, b]) => [a, { ...b, durationValue: 6000 }]);
    packs.forEach((g, i) => {
      expect(out[g].workouts[0].steps[1]).toMatchObject({ durationValue: 6000, targetPaceMinPerKm: 210 + i * 10, futureField: i + 1 });
      expect(out[g].workouts[0].steps[0].notes).toBe(['א', 'ב', 'ג'][i]);
    });
  });
  it('a new pace for each pack reaches that pack', () => {
    const out = edit(warm, ([a, b]) => [a, { ...b, ...pace(180), group2Pace: { min: 190, max: 190 }, group3Pace: { min: 200, max: 200 } }]);
    packs.forEach((g, i) => expect(out[g].workouts[0].steps[1].targetPaceMinPerKm).toBe(180 + i * 10));
  });
  it('a step added, removed and moved keeps every other step', () => {
    const added = edit(warm, (s) => [s[0], st({ type: 'cooldown', durationValue: 1000 }), s[1]]);
    const removed = edit(warm, (s) => [s[1]]);
    const moved = edit(warm, (s) => [s[1], s[0]]);
    packs.forEach((g, i) => {
      expect(added[g].workouts[0].steps.map((s) => [s.order, s.durationValue])).toEqual([[1, 2000], [2, 1000], [3, 5000]]);
      expect(added[g].workouts[0].steps[2]).toMatchObject({ targetPaceMinPerKm: 210 + i * 10, futureField: i + 1 });
      expect(removed[g].workouts[0].steps).toMatchObject([{ order: 1, targetPaceMinPerKm: 210 + i * 10, futureField: i + 1 }]);
      expect(moved[g].workouts[0].steps[1]).toMatchObject({ order: 2, notes: ['א', 'ב', 'ג'][i] });
    });
  });
  it('a workout added on an empty day is saved in all packs, and the page adds it this way', () => {
    const stored = three((n) => [touched(), wo(2, 'שלישי', [STEPS['a pace per pack'](n)])]);
    const out = planner(stored, 2, { name: 'שבת', steps: [st({ ...pace(240), group2Pace: { min: 250, max: 250 }, group3Pace: { min: 260, max: 260 } })] });
    packs.forEach((g, i) => {
      same(out[g].workouts.slice(0, 2).map((w) => w.steps), stored[g].workouts.map((w) => w.steps));
      expect(out[g].workouts[2]).toMatchObject({ dayOfWeek: 6, name: 'שבת', steps: [{ targetPaceMinPerKm: 240 + i * 10 }] });
    });
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    // The workout itself; only with the "important workout" switch on does its mark go along (keepMark).
    expect(page).toContain('const next = markOn ? keepMark(parsedPlan.workouts, index, workout, teamDays) : workout;');
    expect(page).toContain('handleWorkoutsChange(putWorkout(parsedPlan.workouts, index, next), { index, origins })');
  });
  it('a step inside a repeat inside a repeat', () => {
    const out = edit((n) => [STEPS['a repeat inside a repeat'](n)], ([r]) => [{ ...r, repeatSteps: [{ ...r.repeatSteps![0], repeatSteps: [{ ...r.repeatSteps![0].repeatSteps![0], durationValue: 300 }, r.repeatSteps![0].repeatSteps![1]] }, r.repeatSteps![1]] }]);
    packs.forEach((g, i) => expect(out[g].workouts[0].steps[0].repeatSteps![0].repeatSteps![0]).toMatchObject({ durationValue: 300, targetPaceMinPerKm: 195 + i * 5 }));
  });
  it('is refused when the packs have different steps, or that value is a pack\'s own', () => {
    const longer = (n: number) => Array.from({ length: n }, () => st({}));
    expect(() => edit(longer, (s) => [{ ...s[0], durationValue: 1 }])).toThrow(PackStepsDiffer);
    expect(() => edit((n) => [STEPS['other distance per pack'](n)], ([s]) => [{ ...s, durationValue: 1 }])).toThrow(PackStepsDiffer);
    expect(() => edit((n) => [STEPS['other reps per pack'](n)], ([s]) => [{ ...s, repeatCount: 2 }])).toThrow(PackStepsDiffer);
    expect(() => edit(warm, ([a, b]) => [{ ...a, notes: 'ד' }, b])).toThrow(PackStepsDiffer);
    const who = (f: (n: number) => WorkoutStep[]) => { try { edit(f, ([s]) => [{ ...s, durationValue: 1 }]); } catch (e) { return (e as PackStepsDiffer).packs; } return null; };
    expect(who((n) => [st({ durationValue: n === 3 ? 4000 : 5000 })])).toEqual([3]);
    expect(who((n) => [st({ durationValue: n === 2 ? 4000 : 5000 })])).toEqual([2]);
    expect(who((n) => [st({ durationValue: n * 1000 })])).toEqual([2, 3]);
  });
  // Two steps that look the same on the one list, or come to: which is which is known, not read from their looks.
  const m = (...v: number[]) => v.map((x) => st({ durationValue: x }));
  it('a step that comes to look like another one is still itself', () => {
    const p = (n: number) => [st({ durationValue: 400, futureField: n }), st({ durationValue: 600, futureField: n * 10 })];
    const out = edit(p, ([a, b]) => [a, { ...b, durationValue: 400 }]);
    packs.forEach((g, i) => expect(out[g].workouts[0].steps).toMatchObject([{ durationValue: 400, futureField: i + 1 }, { durationValue: 400, futureField: (i + 1) * 10 }]));
    const own = edit((n) => (n === 2 ? m(500, 600) : m(400, 600)), ([a, b]) => [a, { ...b, durationValue: 400 }]);
    expect(packs.map((g) => lengths(own, g))).toEqual([[400, 400], [500, 400], [400, 400]]);
  });
  it('a step put inside a new repeat, taken out of one, and copied keeps what is the pack\'s own', () => {
    const p = (n: number) => m(n === 2 ? 500 : 400, 900);
    const wrapped = edit(p, ([a, b]) => [{ ...st({ repeatCount: 3 }), _id: newId(), repeatSteps: [a] } as DraftStep, b]);
    expect(lengths(wrapped, 'group2')).toEqual([[500], 900]);
    expect(wrapped.group2.workouts[0].steps[0]).toMatchObject({ repeatCount: 3, durationValue: 500 });
    const inRepeat = edit(p, (s) => { const rep = { ...st({ repeatCount: 2 }), _id: newId(), repeatSteps: [{ ...st({ durationValue: 100 }), _id: newId() }] } as DraftStep; return moveStep(insertAt(s, rep, { kind: 'top', index: 0 })!, s[0]._id, { kind: 'in', repeatId: rep._id, index: 1 })!; });
    expect(lengths(inRepeat, 'group2')).toEqual([[100, 500], 900]);
    const out = edit((n) => [rep(4, ...p(n))], (s) => unwrapRepeat(s, s[0]._id));
    expect(lengths(out, 'group2')).toEqual([500, 900]);
    const copy = edit(p, (s) => duplicateStep(s, s[0]._id)!.steps);
    expect(lengths(copy, 'group2')).toEqual([500, 500, 900]);
    expect(lengths(copy, 'group1')).toEqual([400, 400, 900]);
  });
  it('of steps that look the same, the one that was deleted or moved is the one', () => {
    const p = (n: number) => [...m(n === 2 ? 500 : 400), st({ type: 'rest', durationType: 'time', durationValue: 60 }), ...m(n === 2 ? 700 : 400)];
    expect(lengths(edit(p, (s) => removeStep(s, s[0]._id)), 'group2')).toEqual([60, 700]);
    expect(lengths(edit(p, (s) => removeStep(s, s[2]._id)), 'group2')).toEqual([500, 60]);
    expect(lengths(edit(p, (s) => moveStep(s, s[0]._id, { kind: 'top', index: 3 })!), 'group2')).toEqual([60, 700, 500]);
    expect(lengths(edit(p, ([a, b, c]) => [c, b, a]), 'group2')).toEqual([700, 60, 500]);
    expect(lengths(edit((n) => m(n === 2 ? 500 : 400, n === 2 ? 700 : 400), ([, b]) => [b]), 'group2')).toEqual([700]);
  });
  it('without knowing where the steps came from, an added or removed one is refused', () => {
    const stored = three(() => [wo(0, 'א', m(400, 600))]);
    expect(() => planner(stored, 0, { steps: m(400) })).toThrow(PackStepsDiffer);
  });
  it('a new zone is not written on a pack that has a pace and no zone', () => {
    const p = (n: number) => [n === 1 ? st({ targetType: 'pace', targetZone: 'easy' }) : st(pace(300))];
    expect(() => edit(p, ([s]) => [{ ...s, targetZone: 'tempo' }])).toThrow(PackStepsDiffer);
  });
  it('a pack changed in the studio: the next edit starts from it', () => {
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    for (const f of ['const handleClipboardWorkoutChange', 'const undoAutoFixesForSession']) expect(page.slice(page.indexOf(f)).split('\n  };')[0]).toContain('setParsedPlan(mergeGroupsToUnified(');
    const stored = three(() => [wo(0, 'א', [st(pace(240))])]);
    Object.assign(stored.group2.workouts[0].steps[0], pace(260));
    const { grouped, one } = open(stored);
    const w = one.workouts[0];
    const out = applyUnifiedEditsToGroups(grouped, { workouts: [{ ...w, steps: [{ ...w.steps[0], ...pace(235) }] }] }, one, { index: 0 });
    expect(packs.map((g) => out[g].workouts[0].steps[0].targetPaceMinPerKm)).toEqual([235, 260, 240]); // the list shows each pack's own by now
  });
  it('after a board was changed or published the list still has the three packs in it', () => {
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    expect(page).not.toMatch(/setParsedPlan\([\w.]*\.group1\)/);
    const stored = three((n) => [touched(), wo(2, 'שלישי', [STEPS['a pace per pack'](n)])]);
    stored.group2.workouts[1].steps[0].durationValue = 4000; // the board of pack 2 was refined
    const out = planner(stored, 1);
    for (const g of packs) same(out[g].workouts[1].steps, stored[g].workouts[1].steps);
  });
});

describe('planner page: whole workouts', () => {
  const packs = ['group1', 'group2', 'group3'] as const;
  const names = (g: { workouts: ParsedWorkout[] }) => g.workouts.map((w) => `${w.name}:${w.steps.map((s) => s.durationValue)}`);
  /** Pack 2 has its own lengths and a session of its own; pack 3 has no "ב". */
  const week = () => three((n) => [wo(0, 'א', [st({ durationValue: n * 1000 })]), ...(n === 3 ? [] : [wo(1, 'ב', [st({ durationValue: n * 1000 + 1 })])]),
    ...(n === 2 ? [wo(2, 'רק 2', [st({ durationValue: 7000 })])] : []), wo(3, 'ג', [st({ durationValue: n * 1000 + 2 })])]);
  const change = (f: (w: ParsedWorkout[]) => ParsedWorkout[]) => {
    const { grouped, one } = open(week());
    const out = applyUnifiedEditsToGroups(grouped, { ...one, workouts: f(one.workouts) }, one);
    return packs.map((g) => names(out[g]));
  };
  it('one is added', () => {
    expect(change((w) => putWorkout(w, w.length, wo(5, 'ד', [st({ durationValue: 9 })])))).toEqual([
      ['א:1000', 'ב:1001', 'ג:1002', 'ד:9'], ['א:2000', 'ב:2001', 'רק 2:7000', 'ג:2002', 'ד:9'], ['א:3000', 'ג:3002', 'ד:9']]);
  });
  it('one is deleted', () => {
    expect(change((w) => w.slice(1))).toEqual([['ב:1001', 'ג:1002'], ['ב:2001', 'רק 2:7000', 'ג:2002'], ['ג:3002']]);
    expect(change((w) => [w[0], w[2]])).toEqual([['א:1000', 'ג:1002'], ['א:2000', 'רק 2:7000', 'ג:2002'], ['א:3000', 'ג:3002']]);
  });
  it('one is moved', () => {
    expect(change((w) => [w[2], w[0], w[1]])).toEqual([['ג:1002', 'א:1000', 'ב:1001'], ['ג:2002', 'א:2000', 'ב:2001', 'רק 2:7000'], ['ג:3002', 'א:3000']]);
  });
  it('one is deleted and another changed in the same go: refused, it can\'t be told', () => {
    expect(() => change((w) => [{ ...w[1], name: 'x' }, w[2]])).toThrow(PackStepsDiffer);
  });
  it('a pack where the same session is not certain is left as it is, and an edit of that session is refused', () => {
    const stored = three((n) => [touched(), wo(2, n === 1 ? 'בוקר' : 'א', [st({})]), wo(2, n === 1 ? 'ערב' : 'ב', [st({})]), ...(n === 2 ? [wo(2, 'ג', [st({})])] : [])]);
    const out = planner(stored, 0);
    for (const g of packs) same(out[g].workouts.slice(1), stored[g].workouts.slice(1));
    try { planner(stored, 1); expect.unreachable(); } catch (e) { expect((e as PackStepsDiffer).packs).toContain(2); }
  });
  it('a pack\'s own name for the session is not written over', () => {
    const stored = three((n) => [wo(0, n === 3 ? 'שם אחר' : 'א', [st({})])]);
    expect(() => planner(stored, 0)).toThrow(PackStepsDiffer);
  });
});

// ── the workouts table ───────────────────────────────────────────────────────────────────────────
describe('workouts table', () => {
  const table = (ws: ParsedWorkout[], edit: (r: ReturnType<typeof workoutsToRows>) => void = () => {}) => {
    const rows = workoutsToRows(ws); edit(rows);
    return (normalizeParsedWorkouts(stripAnnotations({ workouts: rowsToWorkouts(rows, ws) } as never)) as unknown as ParsedWeeklyPlan).workouts;
  };
  const list = (k: string) => {
    const [a, b, c] = [1, 2, 3].map(STEPS[k]);
    const packs = a.targetPaceMinPerKm && b.targetPaceMinPerKm && b.targetPaceMinPerKm !== a.targetPaceMinPerKm
      ? { group2Pace: { min: b.targetPaceMinPerKm, max: b.targetPaceMaxPerKm! }, group3Pace: { min: c.targetPaceMinPerKm!, max: c.targetPaceMaxPerKm! } } : {};
    return { ...a, ...packs } as WorkoutStep;
  };
  const week = (k: string) => (normalizeParsedWorkouts({ workouts: [touched(), wo(2, 'שלישי', [st({ type: 'warmup', durationValue: 2000 }), list(k)]), wo(2, 'ערב - אופציה', [list(k)], { optional: true, futureField: 1 }), wo(4, 'מנוחה', [], { description: 'יום חופש' })] })).workouts;
  it.each(Object.keys(STEPS))('%s: nothing touched', (k) => { const w = week(k); same(table(w), w); });
  it.each(Object.keys(STEPS))('%s: another row of the same session is edited', (k) => {
    const w = week(k);
    const out = table(w, (rows) => { const r = rows.find((x) => x.day === 2 && !x.locked); if (r) r.duration = '3 ק״מ'; });
    same(out[1].steps[1], w[1].steps[1]);
  });
  it('rows that look the same: the deleted one goes, and a moved, copied or split one keeps its own', () => {
    const own = (v: number) => st({ durationValue: 400, futureField: v });
    const w = normalizeParsedWorkouts({ workouts: [wo(2, 'א', [own(1), own(2), st({ durationValue: 900, futureField: 3 })])] }).workouts;
    const fields = (rows: (r: ReturnType<typeof workoutsToRows>) => ReturnType<typeof workoutsToRows>) => rowsToWorkouts(rows(workoutsToRows(w)), w).map((x) => x.steps.map((s) => (s as unknown as { futureField?: number }).futureField ?? null));
    expect(fields(([, b, c]) => [b, c])).toEqual([[2, 3]]);
    expect(fields(([a, b, c]) => [c, a, b])).toEqual([[3, 1, 2]]);
    expect(fields(([a, b, c]) => [a, b, { ...c, duration: '400' }])).toEqual([[1, 2, 3]]);
    expect(fields(([a, b, c]) => [a, { ...b, at: undefined, duration: '100' }, b, c])).toEqual([[1, null, 2, 3]]);
    expect(fields(([a, b, c]) => [a, b, { ...c, day: 4 }])).toEqual([[1, 2], [3]]);
  });
  it('a note is added to a rest day with words', () => {
    const w = week('one pace');
    const out = table(w, (rows) => { rows.find((x) => x.day === 4)!.notes = 'יום חופש מלא'; });
    expect(JSON.stringify(out[3])).toContain('יום חופש מלא');
    expect(out[3].steps).toEqual([]);
  });
  it('sessions stored out of day order stay in their order', () => {
    const w = normalizeParsedWorkouts({ workouts: [wo(3, 'ד', [st({})]), wo(1, 'ב', [st({})])] }).workouts;
    same(table(w), w);
  });
  it('a rest day stored without a list of steps', () => {
    const w = [touched(), { dayOfWeek: 4, name: 'מנוחה' } as ParsedWorkout, { dayOfWeek: 4, name: 'ערב' } as ParsedWorkout];
    expect(table(w)).toHaveLength(3);
  });
});
