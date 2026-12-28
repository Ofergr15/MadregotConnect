import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { LibraryStep } from '@/lib/academy/library';

/**
 * The first trainee ran 4:30, their week was written, and then they ran 4:20. The week that is stored keeps its 4:30 paces, and
 * says so (`pacedFor`): whoever gets it from there is priced against 4:30, not against the newest test.
 */
const OLD = 270, NEW = 260, B = 300, OF_A = { tempo: 6 }, OF_B = { tempo: -4 };
const LAST = '2026-10-11', NOW = '2026-10-18', TODAY = '2026-10-20', DAY = '2026-10-22';
let stored: Record<string, ParsedWorkout[]> = {};
const written: Array<{ athleteId: string; workouts: ParsedWorkout[] }> = [];
const sec = (id: string) => (id === 'a' ? NEW : B);

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => TODAY }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c', isSuperUser: false }, pair: null }), visibleTraineeIds: async () => null,
}));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), noClubWeekIds: async (_s: unknown, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/academy/book-server', async (orig) => ({
  ...(await orig<object>()),
  allAcademyTraineeIds: async () => ['a', 'b'],
  loadTraineeWeeks: async (_s: unknown, ids: string[], week: string) => Object.fromEntries(ids.map((id) => {
    const workouts = stored[`${id}|${week}`];
    return [id, { planId: workouts ? 'p' : null, workouts: workouts ?? [] }];
  })),
  loadTrainees: async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, name: id, isAcademy: true, active: true, bandNumber: 2, bandThresholdSec: null, hasGarmin: true })),
  loadThresholdSources: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { sec: sec(id), source: 'test' }])),
  loadClubWeek: async () => null, loadPackReferences: async () => null, loadSeniorSeed: async () => [],
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/coach-tools-server')>()),
  loadTestBasis: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { thresholdSec: sec(id), testDate: '2026-10-15', source: 'test' }])),
  loadDecisions: async () => ({ stored: true, rows: [] }), recordDecision: async () => true, weekCounts: async () => ({}),
  loadPaceAdjusts: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, {}])),
  writeWeek: async (_s: unknown, x: (typeof written)[number] & { weekStart: string }) => { written.push(x); return { athleteId: x.athleteId, weekStart: x.weekStart, status: 'saved' }; },
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {} }));

const copyRoute = await import('@/app/api/academy/copy-week/route');
const dayRoute = await import('@/app/api/academy/day-plan/route');
const { applyPaceAdjust, copyWeek, copyWorkout } = await import('@/lib/academy/coach-tools');
const { movesOf, pacedForSec, withMoves, withPacedFor } = await import('@/lib/academy/paced-for');
const { resolveLibraryWorkout } = await import('@/lib/academy/library');
const { buildImport } = await import('@/lib/academy/book-import');
const { seniorSeedWorkouts } = await import('@/lib/academy/book-server');
const { materialiseWeek } = await import('@/lib/academy/plan-slot');
const { convertToGarminWorkout } = await import('@/lib/garmin/converter');
const { serializeWatchWorkout } = await import('@/lib/watch/serialize');
const { buildWeekBreakdown } = await import('@/lib/plans/workout-parsing');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { weekVersionOf } = await import('@/lib/plan-builder/week-version');
const { libraryWorkout } = await import('@/lib/workouts/library');
const { draftWorkout } = await import('@/lib/coach/week-suggestion');

/** 20 minutes at threshold, 4:30. */
const plain: ParsedWorkout = {
  dayOfWeek: 4, name: 'טמפו',
  steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetZone: 'threshold', targetPaceMinPerKm: 266, targetPaceMaxPerKm: 274 }],
};
/** As it was stored before this field, and as it is stored now. */
const before = applyPaceAdjust(plain, OLD, OF_A);
const marked = applyPaceAdjust(withPacedFor(plain, OLD), OLD, OF_A);
const centre = (w: Pick<ParsedWorkout, 'steps'>) => (w.steps[0].targetPaceMinPerKm! + w.steps[0].targetPaceMaxPerKm!) / 2;
const near = (got: number, want: number) => expect(Math.abs(got - want), `${got} for ${want}`).toBeLessThanOrEqual(1);
const given = (steps: LibraryStep[]) => centre(applyPaceAdjust(resolveLibraryWorkout({ name: 'x', notes: null, steps }, { thresholdPaceSec: B, dayOfWeek: 4 })!, B, OF_B));
const copied = async (w: ParsedWorkout) => {
  written.length = 0;
  stored = { [`a|${LAST}`]: [w] };
  const r = await copyRoute.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ sourceAthleteId: 'a', sourceWeek: LAST, weeks: 1, recipients: ['a', 'b'], mode: 'same', send: true }) }));
  expect(r.status).toBe(200);
  const of = Object.fromEntries(written.map((x) => [x.athleteId, x.workouts[0]]));
  return { a: of.a!, b: of.b! };
};
const reopened = async (w: ParsedWorkout) => {
  stored = { [`a|${NOW}`]: [w] };
  return (await (await dayRoute.GET(new Request(`http://x?athleteId=a&date=${DAY}`))).json()).existingEdit;
};
const inBook = (w: ParsedWorkout) => buildImport({ plans: [{ id: 'p', athleteId: 'a', weekStart: LAST, parsed: { workouts: [w] } }], thresholds: { a: NEW }, clubReferenceSec: null, existing: [] })[0];

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('a week written before the newest test', () => {
  it('a pace update keeps what it says', () => {
    expect([centre(marked), pacedForSec(marked)]).toEqual([276, OLD]);
    const off = applyPaceAdjust(marked, NEW, {});
    expect([centre(off), pacedForSec(off)]).toEqual([270, OLD]);
  });

  it('copied: 5:00 for the second and 4:20 for the first, and each copy says its own', async () => {
    const { a, b } = await copied(marked);
    near(centre(b), 300);
    near(centre(a), 260);
    expect([pacedForSec(a), pacedForSec(b)]).toEqual([NEW, B]);
    expect(JSON.stringify(b)).not.toMatch(/"thresholdSec":2[67]0/);
  });

  it('+5% reads it against the same threshold', () => {
    const [one] = copyWeek({ workouts: [marked], sourceThresholdSec: NEW, targetThresholdSec: B, mode: 'plus5' });
    near(centre(one.workout), 300);
  });

  it('opened again and in the book: 4:56 for the second, and neither carries the field', async () => {
    const edit = await reopened(marked), entry = inBook(marked);
    near(given(edit.steps), 296);
    near(given(entry.steps!), 296);
    expect(JSON.stringify([edit, entry])).not.toMatch(/pacedFor|"moved"/);
  });

  it('one without the field is read against the threshold of today, as before', async () => {
    const { a, b } = await copied(before);
    near(centre(b), 311);
    near(centre(a), 270);
    near(given((await reopened(before)).steps), 307);
    near(given(inBook(before).steps!), 307);
  });
});

describe('how far the update moved each step', () => {
  const step = (sec: number, zone?: string, more: object = {}) => ({ order: 1, type: 'active' as const, durationType: 'time' as const, durationValue: 600, targetType: 'pace' as const, ...(zone ? { targetZone: zone } : {}), targetPaceMinPerKm: sec - 4, targetPaceMaxPerKm: sec + 4, ...more });
  const of = (...steps: ParsedWorkout['steps']): ParsedWorkout => ({ dayOfWeek: 4, name: 'x', steps });
  const priced = (w: ParsedWorkout, adjust: object) => applyPaceAdjust(withPacedFor(w, OLD), OLD, adjust);
  const all = (w: Pick<ParsedWorkout, 'steps'>): number[] => w.steps.flatMap((s) => [...(s.targetPaceMinPerKm ? [(s.targetPaceMinPerKm + s.targetPaceMaxPerKm!) / 2] : []), ...(s.repeatSteps ? all({ steps: s.repeatSteps }) : [])]);
  const without = (w: ParsedWorkout): ParsedWorkout => { const { moved: _m, ...rest } = w.pacedFor!; return { ...w, pacedFor: rest }; };
  /** Base pace, the update on it, the next one, and what it comes to. */
  const ROWS: Array<[number, object, object, number]> = [
    [265, { tempo: -10 }, { tempo: -4 }, 261], [265, { tempo: -10 }, { tempo: -10, reps: -5 }, 255], [265, { tempo: -10 }, {}, 265],
    [255, { reps: 15 }, { reps: 4 }, 259], [255, { reps: 15 }, { reps: 15, tempo: -10 }, 270], [255, { reps: 15 }, {}, 255],
    // Two bases that leave the same pace: only what is said tells them apart.
    [262, { tempo: -10 }, { tempo: -4 }, 262], [272, { tempo: -10 }, { tempo: -4 }, 268], [263, { reps: 10 }, { reps: 4 }, 263], [253, { reps: 10 }, { reps: 4 }, 257],
    [290, { tempo: 15 }, {}, 290], [308, { tempo: 15 }, {}, 308], [293, { tempo: 15 }, {}, 293],
    [265, { zones: { interval: 263 } }, {}, 265], [251, { zones: { interval: 246 } }, { reps: -7, zones: { interval: 246 } }, 246],
  ];

  it('every row, with a zone on the step, with none, and inside a repeat', () => {
    for (const [base, first, next, want] of ROWS) for (const zone of [undefined, 'marathon_pace', 'tempo', 'threshold', 'interval']) {
      const said = `${base} ${zone} ${JSON.stringify(first)} -> ${JSON.stringify(next)}`;
      expect(all(applyPaceAdjust(priced(of(step(base, zone)), first), OLD, next)), said).toEqual([want]);
      const set = { order: 2, type: 'interval' as const, durationType: 'open' as const, targetType: 'no_target' as const, repeatCount: 4, repeatSteps: [step(base, zone), step(330, 'easy')] };
      expect(all(applyPaceAdjust(priced(of(step(330, 'easy'), set), first), OLD, next)), said).toEqual([330, want, 330]);
    }
  });

  it('a chain of updates ends where one update would, and says the threshold all along', () => {
    let w = priced(of(step(265), step(250), step(290), step(308)), {});
    for (const next of [{ tempo: -10 }, { tempo: 15, reps: 15 }, { zones: { interval: 240, threshold: 280 } }, { easy: -15, tempo: -4 }, { tempo: -10, reps: 6 }]) {
      w = JSON.parse(JSON.stringify(applyPaceAdjust(w, NEW, next)));
      expect(all(w), JSON.stringify(next)).toEqual(all(priced(of(step(265), step(250), step(290), step(308)), next)));
      expect(pacedForSec(w)).toBe(OLD);
    }
    expect(all(applyPaceAdjust(w, NEW, {}))).toEqual([265, 250, 290, 308]);
  });

  it('with none, or with what cannot be read, it is as it was before the field, and nothing throws', () => {
    const w = priced(of(step(265), step(272)), { tempo: -10 });
    const guess = all(applyPaceAdjust(without(w), OLD, { tempo: -4 }));
    expect(guess).not.toEqual(all(applyPaceAdjust(w, OLD, { tempo: -4 })));
    const good = w.pacedFor!.moved!;
    for (const bad of [null, 'x', 5, {}, [], [good[0]], [...good, good[0]], [null, null], [[1], 'x'], good.map(([a, b]) => [a, b, 'x']), good.map(([a, b]) => [a, b, null]), good.map(([a, b]) => [a, b, 9999]), good.map(([, , by]) => by)]) {
      expect(all(applyPaceAdjust({ ...w, pacedFor: { ...w.pacedFor!, moved: bad as never } }, OLD, { tempo: -4 })), JSON.stringify(bad)).toEqual(guess);
    }
    for (const bad of [null, 'x', 7, []]) expect(() => applyPaceAdjust({ ...w, pacedFor: bad as never }, OLD, { tempo: -4 })).not.toThrow();
    // A mark with no update beside it: the paces are as they stand.
    expect(all(applyPaceAdjust({ ...w, paceAdjust: undefined }, OLD, { easy: 5 }))).toEqual([255, 262]);
  });

  it('one pace changed since: the others are still known. A step added or taken out: none is', () => {
    const w = priced(of(step(272), step(265)), { tempo: -10 });
    const edited = { ...w, steps: [w.steps[0], { ...w.steps[1], targetPaceMinPerKm: 280, targetPaceMaxPerKm: 280 }] };
    expect(pacedForSec(edited)).toBeNull();
    expect(movesOf(edited)!.size).toBe(1);
    const next = applyPaceAdjust(edited, OLD, { tempo: -4 });
    expect(all(next)).toEqual([268, 286]);
    expect(all(applyPaceAdjust(next, OLD, {})), 'and it goes on being known').toEqual([272, 290]);
    for (const steps of [[...w.steps, step(330)], [w.steps[0]]]) {
      expect(movesOf({ ...w, steps })).toBeNull();
      expect(all(applyPaceAdjust({ ...w, steps }, OLD, { tempo: -4 }))[0], 'as without the field').toBe(262);
    }
  });

  it('given to another, opened again, in the book and in a copy of the week: from 4:32, not from 4:22', async () => {
    const w = priced(of(step(272)), { tempo: -10 });
    near(centre(copyWorkout({ workout: w, sourceThresholdSec: NEW, targetThresholdSec: B, mode: 'same' }).workout), (272 / OLD) * B);
    near(centre(copyWorkout({ workout: without(w), sourceThresholdSec: NEW, targetThresholdSec: B, mode: 'same' }).workout), (262 / OLD) * B);
    const { a, b } = await copied(w);
    near(centre(a), (272 / OLD) * NEW);
    near(centre(b), (272 / OLD) * B);
    for (const x of [a, b]) expect(x.pacedFor!.moved, 'their own, not the first one\'s').toEqual([[x.steps[0].targetPaceMinPerKm, x.steps[0].targetPaceMaxPerKm, 0]]);
    near(given((await reopened(w)).steps), (272 / OLD) * B - 4);
    near(given(inBook(w).steps!), (272 / OLD) * B - 4);
  });

  it('a pace typed as a number stays that number for the same trainee after a new test', async () => {
    const typed = applyPaceAdjust(withMoves(of(step(240)), new Map()), OLD, {});
    const { a, b } = await copied(typed);
    near(centre(a), 240);
    near(centre(b), (240 / NEW) * B);
    // As with no field at all.
    const { pacedFor: _f, ...old } = typed;
    const was = await copied(old);
    expect([a.steps, b.steps]).toEqual([was.a.steps, was.b.steps]);
    expect([pacedForSec(a), pacedForSec(was.a), pacedForSec(b)], 'nor does the copy say a threshold').toEqual([null, null, B]);
    near(centre((await copied(a)).a), 240);
    const edit = await reopened(typed);
    near(centre(resolveLibraryWorkout({ name: 'x', notes: null, steps: edit.steps }, { thresholdPaceSec: NEW, dayOfWeek: 4 })!), 240);
    // One typed among priced ones: not told apart, so none is written again.
    const mixed = priced(of(step(272), step(290)), {});
    mixed.steps[1] = step(240);
    const again = (await copied(mixed)).a;
    all(again).forEach((x, i) => near(x, [272, 240][i]!));
    // What the update did to it is still known.
    expect(all(applyPaceAdjust(applyPaceAdjust(withMoves(of(step(272)), new Map()), NEW, { tempo: -10 }), NEW, {}))).toEqual([272]);
  });

  it('two steps of one pace that were moved differently: not known, they may have changed places', () => {
    const w = priced(of(step(272), step(262), step(330)), { tempo: -10 });
    expect(all(w)).toEqual([262, 262, 330]);
    expect([...movesOf(w)!.keys()]).toEqual([w.steps[2]]);
    expect([...movesOf(priced(of(step(272), step(272)), { tempo: -10 }))!.values()]).toEqual([-10, -10]);
  });

  it('a workout or a step that cannot be read stops neither an update nor the book', () => {
    const w = priced(of(step(272)), { tempo: -10 });
    const broken = { ...w, steps: [null, ...w.steps] } as unknown as ParsedWorkout;
    expect(applyPaceAdjust(broken, OLD, { tempo: -4 }).steps.map((s) => s && centre({ steps: [s] }))).toEqual([null, 268]);
    for (const steps of [null, undefined, 'x']) expect(applyPaceAdjust({ ...w, steps } as never, OLD, { tempo: -4 }).steps).toEqual(steps);
    const plans = [{ id: 'p', athleteId: 'a', weekStart: LAST, parsed: { workouts: [null, w] } }] as never;
    expect(buildImport({ plans, thresholds: { a: NEW }, clubReferenceSec: null, existing: [] })).toHaveLength(1);
  });

  it('through an app that sends back every field it does not know, with one pace changed there', () => {
    const w = priced(of(step(272), step(265)), { tempo: -10 });
    const raw = JSON.parse(JSON.stringify({ workouts: [{ ...w, someNewField: { a: 1 } }] }));
    expect(all(applyPaceAdjust(normalizeParsedWorkouts(raw).workouts[0], NEW, { tempo: -4 }))).toEqual([268, 261]);
    Object.assign(raw.workouts[0].steps[1], { targetPaceMinPerKm: 280, targetPaceMaxPerKm: 280 });
    const back = normalizeParsedWorkouts(raw).workouts[0];
    expect(back.pacedFor).toEqual(w.pacedFor);
    expect(all(applyPaceAdjust(back, OLD, { tempo: -4 }))).toEqual([268, 286]);
  });
});

describe('the field', () => {
  it('counts only for the paces it was said of', async () => {
    const edited = { ...marked, steps: marked.steps.map((s) => ({ ...s, targetPaceMinPerKm: 262, targetPaceMaxPerKm: 270 })) };
    expect(pacedForSec(edited)).toBeNull();
    expect((await copied(edited)).b).toEqual((await copied({ ...edited, pacedFor: undefined })).b);
    // A length is not a pace: still known.
    expect(pacedForSec({ ...marked, steps: marked.steps.map((s) => ({ ...s, durationValue: 900 })) })).toBe(OLD);
    for (const bad of [null, 'x', {}, { thresholdSec: 'x', of: 1 }, { thresholdSec: -1, of: marked.pacedFor!.of }]) expect(pacedForSec({ ...marked, pacedFor: bad as never })).toBeNull();
    expect(withPacedFor({ ...plain, steps: [{ order: 1, type: 'active', durationType: 'open', targetType: 'no_target' }] }, OLD)).not.toHaveProperty('pacedFor');
  });

  it('to oneself with no test the paces stay, as before', () => {
    const { workout } = copyWorkout({ workout: marked, sourceThresholdSec: null, targetThresholdSec: null, sameTrainee: true, mode: 'same' });
    near(centre(workout), 276);
    expect(workout).not.toHaveProperty('pacedFor');
  });

  it('is written where a trainee is priced from the club\'s week and from the book, and not where the packs are not clear', () => {
    const club = { workouts: [plain] };
    const refs = { 1: 240, 2: 270, 3: 300 } as const;
    expect(pacedForSec(seniorSeedWorkouts(club, 2, refs, B)[0])).toBe(B);
    expect(seniorSeedWorkouts(club, 2, null, B)[0]).not.toHaveProperty('pacedFor');
    expect(seniorSeedWorkouts(club, 2, refs, null)[0]).not.toHaveProperty('pacedFor');
    const entry = { id: 'e', name: 'x', notes: null, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetZone: 'threshold', intensity: { fastPct: 102, slowPct: 98 } }] };
    const week = materialiseWeek({ 4: { source: 'book', entry } } as never, { athleteId: 'b', thresholdPaceSec: B, bandThresholdPaceSec: null, offsetSec: null } as never);
    expect(pacedForSec(week.workouts[0])).toBe(B);
  });

  it('is kept by a save, and is no change of the week', () => {
    const saved = JSON.parse(JSON.stringify(normalizeParsedWorkouts({ workouts: [marked] }).workouts)) as ParsedWorkout[];
    expect(pacedForSec(saved[0])).toBe(OLD);
    expect(weekVersionOf([marked])).toBe(weekVersionOf([before]));
  });

  it('is not on a watch, in what the trainee reads, or in the library', () => {
    const [saved] = normalizeParsedWorkouts({ workouts: [marked] }).workouts;
    const { pacedFor: _f, ...without } = saved;
    const outs: Array<(w: ParsedWorkout) => unknown> = [
      (w) => convertToGarminWorkout(w, {}), (w) => serializeWatchWorkout(w), (w) => buildWeekBreakdown({ workouts: [w] }), libraryWorkout, draftWorkout,
    ];
    for (const out of outs) {
      expect(JSON.stringify(out(saved))).toBe(JSON.stringify(out(without)));
      expect(JSON.stringify(out(saved))).not.toMatch(/pacedFor|"moved"/);
    }
  });
});
