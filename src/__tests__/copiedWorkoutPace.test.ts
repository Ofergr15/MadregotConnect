import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { CoachDecision } from '@/lib/academy/coach-tools';
import type { LibraryStep } from '@/lib/academy/library';

/**
 * A workout that was priced for one trainee holds that trainee's pace update (`paceAdjust`). Given to another one it is at
 * THEIR threshold with THEIR update alone, on every way there: the week copied, the day opened again and sent to more, the book.
 */

const A = 270, B = 300, OF_A = { tempo: 6 }, OF_B = { tempo: -4 };
// 18.10 is a Sunday, and 20.10 the Tuesday of that week.
const LAST = '2026-10-11', NOW = '2026-10-18', NEXT = '2026-10-25', TODAY = '2026-10-20', DAY = '2026-10-22';
let stored: Record<string, ParsedWorkout[]> = {};
let decisions: CoachDecision[] = [];
const written: Array<{ athleteId: string; weekStart: string; workouts: ParsedWorkout[] }> = [];

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => TODAY }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c', isSuperUser: false }, pair: null }), visibleTraineeIds: async () => null,
}));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), noClubWeekIds: async (_s: unknown, ids: string[]) => new Set(ids) }));
/** The second one has no test, and is priced by their level. */
let byLevel = false;
/** The club's week as it is at the trainee's own pace. */
let club: ParsedWorkout[] = [];
const sec = (id: string) => (id === 'a' ? A : B);
vi.mock('@/lib/academy/book-server', () => ({
  allAcademyTraineeIds: async () => ['a', 'b'],
  loadTraineeWeeks: async (_s: unknown, ids: string[], week: string) => Object.fromEntries(ids.map((id) => {
    const workouts = stored[`${id}|${week}`];
    return [id, { planId: workouts ? 'p' : null, workouts: workouts ?? [] }];
  })),
  loadTrainees: async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, name: id, isAcademy: true, active: true, bandNumber: 2, bandThresholdSec: id === 'b' ? B : null, hasGarmin: true })),
  loadThresholdSources: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { sec: sec(id), source: 'test' }])),
  loadClubWeek: async () => null, loadPackReferences: async () => null, loadSeniorSeed: async () => club,
  loadClubPacks: async () => ({ laneOf: () => 2, refs: { 1: 240, 2: 270, 3: 300 } }), seniorSeedWorkouts: () => club,
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/coach-tools-server')>()),
  loadTestBasis: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, byLevel && id === 'b' ? null : { thresholdSec: sec(id), testDate: '2026-10-01', source: 'test' }])),
  loadDecisions: async () => ({ stored: true, rows: decisions }), recordDecision: async () => true, weekCounts: async () => ({}),
  loadPaceAdjusts: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, id === 'a' ? OF_A : OF_B])),
  writeWeek: async (_s: unknown, x: (typeof written)[number]) => { written.push(x); return { athleteId: x.athleteId, weekStart: x.weekStart, status: 'saved' }; },
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {}, notifyMissedWeek: async () => {} }));

const copyRoute = await import('@/app/api/academy/copy-week/route');
const dayRoute = await import('@/app/api/academy/day-plan/route');
const missedRoute = await import('@/app/api/academy/missed-week/route');
const { clubWeekFor } = await import('@/lib/academy/club-week-start');
const { effortFromPace } = await import('@/lib/academy/book-steps');
const { ZONE_INTENSITY } = await import('@/lib/academy/library');
const { applyPaceAdjust, copyWorkout } = await import('@/lib/academy/coach-tools');
const { resolveLibraryWorkout } = await import('@/lib/academy/library');
const { buildImport } = await import('@/lib/academy/book-import');
const { BAND_PACE_NOTE, markBandPriced } = await import('@/lib/academy/day-send');

/** 20 minutes at threshold: 4:30 for A, 5:00 for B. */
const plain: ParsedWorkout = {
  dayOfWeek: 4, name: 'טמפו',
  steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetZone: 'threshold', targetPaceMinPerKm: 266, targetPaceMaxPerKm: 274 }],
};
/** As it is stored for A, with their update in its paces. */
const ofA = applyPaceAdjust(plain, A, OF_A);
const centre = (w: Pick<ParsedWorkout, 'steps'>) => (w.steps[0].targetPaceMinPerKm! + w.steps[0].targetPaceMaxPerKm!) / 2;
const near = (got: number, want: number) => expect(Math.abs(got - want), `${got} for ${want}`).toBeLessThanOrEqual(1);
/** What a send of a day, or of a workout from the book, gives (day-plan `written`). */
const given = (steps: LibraryStep[], threshold: number, adjust: object) =>
  applyPaceAdjust(resolveLibraryWorkout({ name: 'x', notes: null, steps }, { thresholdPaceSec: threshold, dayOfWeek: 4 })!, threshold, adjust);
const update = (athleteId: string, weekStart: string, changes: object): CoachDecision =>
  ({ athleteId, kind: 'pace', action: 'apply', basisTestDate: '2026-10-01', weekStart, changes, reason: null, createdAt: '2026-10-19T08:00:00Z' } as unknown as CoachDecision);

beforeEach(() => { written.length = 0; decisions = []; byLevel = false; club = []; stored = { [`a|${LAST}`]: [ofA] }; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('a workout of one trainee, given to another', () => {
  it('starts at 4:36 for the first: the update is in the stored paces', () => {
    expect(centre(ofA)).toBe(276);
    expect(ofA.paceAdjust).toEqual(OF_A);
  });

  describe('the week copied', () => {
    const copy = async (weeks = 1) => {
      const r = await copyRoute.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ sourceAthleteId: 'a', sourceWeek: LAST, weeks, recipients: ['a', 'b'], mode: 'same', send: true }) }));
      expect(r.status).toBe(200);
      const of = (id: string, week: string) => written.find((x) => x.athleteId === id && x.weekStart === week)!.workouts[0];
      return of;
    };

    it('each gets their own threshold and their own update, once', async () => {
      decisions = [update('a', LAST, OF_A), update('b', LAST, OF_B)];
      const of = await copy();
      near(centre(of('a', NOW)), 276);
      near(centre(of('b', NOW)), 296);
      expect([of('a', NOW).paceAdjust, of('b', NOW).paceAdjust]).toEqual([OF_A, OF_B]);
    });

    it('an update that counts from next week is not in the week that is running', async () => {
      decisions = [update('b', NEXT, OF_B)];
      const of = await copy(2);
      near(centre(of('b', NOW)), 300);
      expect(of('b', NOW).paceAdjust).toBeUndefined();
      near(centre(of('b', NEXT)), 296);
      const got = await (await copyRoute.GET(new Request(`http://x?athleteId=a&weekStart=${LAST}`))).json();
      const b = got.candidates.find((c: { id: string }) => c.id === 'b');
      expect([b.adjust, b.weekAdjusts[NOW], b.weekAdjusts[NEXT]], 'the preview shows the same').toEqual([OF_B, {}, OF_B]);
    });
  });

  it('a day that is opened again holds nobody\'s update: the send adds each one\'s own', async () => {
    stored = { [`a|${NOW}`]: [ofA] };
    const day = await (await dayRoute.GET(new Request(`http://x?athleteId=a&date=${DAY}`))).json();
    near(centre(given(day.existingEdit.steps, A, OF_A)), 276);
    near(centre(given(day.existingEdit.steps, B, OF_B)), 296);
    expect(day.existing[0].paceAdjust, 'what is stored is shown as it is').toEqual(OF_A);
  });

  it('the book keeps it without the update', () => {
    const [entry] = buildImport({ plans: [{ id: 'p', athleteId: 'a', weekStart: LAST, parsed: { workouts: [ofA] } }], thresholds: { a: A }, clubReferenceSec: null, existing: [] });
    near(centre(given(entry.steps!, A, OF_A)), 276);
    near(centre(given(entry.steps!, B, OF_B)), 296);
  });

  describe('an update that carries the pace into another kind', () => {
    const bare = { order: 1, type: 'active' as const, durationType: 'time' as const, durationValue: 1200, targetType: 'pace' as const };
    const at = (zone: string | undefined, intensity: { fastPct: number; slowPct: number }, threshold = A) =>
      resolveLibraryWorkout({ name: 'x', notes: null, steps: [{ ...bare, ...(zone ? { targetZone: zone } : {}), intensity }] }, { thresholdPaceSec: threshold, dayOfWeek: 4 })!;
    const toB = (workout: ParsedWorkout) => centre(copyWorkout({ workout, sourceThresholdSec: A, targetThresholdSec: B, targetAdjust: OF_B, mode: 'same' }).workout);

    it('tempo -10: 4:20 for the first, 4:56 for the second', () => {
      const w = applyPaceAdjust(plain, A, { tempo: -10 });
      expect(centre(w)).toBe(260);
      near(toB(w), 296);
      expect(centre(applyPaceAdjust(w, A, {}))).toBe(270);
      expect(centre(applyPaceAdjust(w, A, { tempo: 6 })), 'and a second update moves it from there').toBe(276);
    });

    it('a total that goes from -10 to -4: 4:26, not 4:20 with -4 more', () => {
      near(centre(applyPaceAdjust(applyPaceAdjust(plain, A, { tempo: -10 }), A, { tempo: -4 })), 266);
    });

    it('reps +15 reads like tempo, and comes off as reps', () => {
      const w = applyPaceAdjust(at('interval', ZONE_INTENSITY.interval!), A, { reps: 15 });
      expect(centre(w)).toBeGreaterThan(265);
      near(toB(w), 279);
    });

    it('every zone, at every update up to 15 s: what was put on comes off', () => {
      const wrong: string[] = [];
      for (const [zone, band] of Object.entries(ZONE_INTENSITY)) for (let t = 200; t <= 400; t += 10) for (const by of [-15, -10, -6, 6, 10, 15]) {
        for (const adjust of [{ tempo: by }, { reps: by }, { easy: by }, { tempo: by, reps: -by }, { tempo: by, reps: by, easy: by }]) {
          const w = at(zone, band, t);
          if (JSON.stringify(applyPaceAdjust(applyPaceAdjust(w, t, adjust), t, {})) !== JSON.stringify(w)) wrong.push(`${zone} ${t} ${JSON.stringify(adjust)}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('a typed pace', () => {
      // 4:25 as the first one runs it, with their -10 in.
      const typed = effortFromPace(265, A, { tempo: -10 });
      const w = applyPaceAdjust(at(typed.zone ?? undefined, typed.intensity), A, { tempo: -10 });
      near(centre(w), 265);
      near(toB(w), (275 / A) * B - 4);
    });

    it('a pace typed near the line between two kinds stays as typed', () => {
      for (const zone of [undefined, ...Object.keys(ZONE_INTENSITY)]) for (const half of [0, 2, 5]) {
        const typed = (sec: number, paceAdjust: object): ParsedWorkout => {
          const { targetZone: _z, ...step } = plain.steps[0];
          return { ...plain, steps: [{ ...step, ...(zone ? { targetZone: zone } : {}), targetPaceMinPerKm: sec - half, targetPaceMaxPerKm: sec + half }], paceAdjust } as ParsedWorkout;
        };
        const said = `${zone} ${half}`;
        // 4:22 beside a tempo update; 5:08 is an easy pace just over tempo's line; 4:23 just over the line of the reps.
        expect(centre(applyPaceAdjust(typed(262, { tempo: -10 }), A, { tempo: -4 })), said).toBe(262);
        expect(centre(applyPaceAdjust(typed(308, { tempo: 10 }), A, { tempo: 4 })), said).toBe(308);
        // Not for a step marked interval: 4:23 there is the same data as a real 4:13 that reps +10 moved, and that one is taken.
        if (zone !== 'interval') expect(centre(applyPaceAdjust(typed(263, { reps: 10 }), A, { reps: 4 })), said).toBe(263);
      }
    });

    describe('a typed pace (a band of 1.5% each way) that an update carried over the line', () => {
      const typed = (sec: number) => { const e = effortFromPace(sec, A); return at(e.zone ?? undefined, e.intensity); };
      const copied = (workout: ParsedWorkout) => centre(copyWorkout({ workout, sourceThresholdSec: A, targetThresholdSec: B, mode: 'same' }).workout);

      it('4:25 with tempo -10', () => {
        const w = applyPaceAdjust(typed(265), A, { tempo: -10 });
        near(centre(w), 255);
        near(centre(applyPaceAdjust(w, A, { tempo: -4 })), 261);
        near(centre(applyPaceAdjust(w, A, { tempo: -10, reps: -5 })), 255);
        near(centre(applyPaceAdjust(w, A, {})), 265);
        near(copied(w), 294);
      });

      it('4:15 with reps +15', () => {
        const w = applyPaceAdjust(typed(255), A, { reps: 15 });
        near(centre(w), 270);
        near(centre(applyPaceAdjust(w, A, { reps: 4 })), 259);
        near(centre(applyPaceAdjust(w, A, { reps: 15, tempo: -10 })), 270);
        near(centre(applyPaceAdjust(w, A, {})), 255);
        near(copied(w), 283);
      });

      it('an interval pace set by hand at 4:23 does not touch a threshold step at 4:25', () => {
        const zones = { interval: 263 };
        const w = applyPaceAdjust(typed(265), A, { zones });
        near(centre(w), 265);
        for (const next of [{}, { zones, reps: -7 }, { zones: { interval: 250 } }]) near(centre(applyPaceAdjust(w, A, next)), 265);
      });
    });

    it('a workout copied with a big update: the next one moves it by the difference', () => {
      const wrong: string[] = [];
      for (const [zone, band] of Object.entries(ZONE_INTENSITY)) for (const by of [-10, 15]) for (const kind of ['tempo', 'reps', 'easy']) {
        const to = (targetAdjust: object) => copyWorkout({ workout: at(zone, band), sourceThresholdSec: A, targetThresholdSec: B, targetAdjust, mode: 'same' }).workout;
        const off = applyPaceAdjust(to({ [kind]: by }), B, {});
        if (Math.abs(centre(off) - centre(to({}))) > 1) wrong.push(`${zone} ${kind} ${by}: ${centre(off)} for ${centre(to({}))}`);
      }
      expect(wrong).toEqual([]);
    });

    it('a zone whose pace was set by hand', () => {
      const w = applyPaceAdjust(plain, A, { tempo: 6, zones: { threshold: 258 } });
      near(centre(w), 258);
      near(toB(w), 296);
      // The same on a step that has no zone: a kind's update beside it moves nothing, and it comes off whole.
      const none = applyPaceAdjust({ ...plain, steps: plain.steps.map(({ targetZone: _z, ...s }) => s) }, A, { zones: { threshold: 258 } });
      expect(applyPaceAdjust(none, A, { tempo: -7, zones: { threshold: 258 } }).steps).toEqual(none.steps);
      near(centre(applyPaceAdjust(none, A, {})), 270);
    });

    it('with no zone: taken off when only one update can have done it, else by the pace as it stands', () => {
      const none = { ...plain, steps: plain.steps.map(({ targetZone: _z, ...s }) => s) };
      near(toB(applyPaceAdjust(none, A, { tempo: -6, reps: -6 })), 296);
      // Known limit: 4:20 can be a tempo moved by -10 or a reps pace nobody moved, and nothing says which.
      expect(centre(applyPaceAdjust(applyPaceAdjust(none, A, { tempo: -10 }), A, {}))).toBe(260);
    });
  });

  it('the second one with no test is priced by their level, and the note says so', async () => {
    byLevel = true;
    const r = await copyRoute.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ sourceAthleteId: 'a', sourceWeek: LAST, weeks: 1, recipients: ['b'], mode: 'same', send: true }) }));
    expect(r.status).toBe(200);
    near(centre(written[0].workouts[0]), 300);
    expect(written[0].workouts[0].description).toContain(BAND_PACE_NOTE);
  });

  describe('an update that counts from next week, in the week that is running', () => {
    const atA = applyPaceAdjust(plain, A, {});
    beforeEach(() => { decisions = [update('a', NEXT, OF_A)]; club = [atA]; });

    it('the club\'s week, copied', async () => {
      const copy = async (weekStart: string) => {
        const r = await copyRoute.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ fromClub: true, athleteId: 'a', weekStart, send: true }) }));
        expect(r.status).toBe(200);
        return centre(written.at(-1)!.workouts[0]);
      };
      near(await copy(NOW), 270);
      near(await copy(NEXT), 276);
    });

    it('the club\'s week, where the week editor starts', async () => {
      const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { group_id: 'g' }, error: null }) }) }) }) };
      const start = async (week: string) => centre((await clubWeekFor(db as never, 'a', { workouts: [plain] }, week))[0]);
      near(await start(NOW), 270);
      near(await start(NEXT), 276);
    });

    it('the week after a missed one', async () => {
      stored = { [`a|${LAST}`]: [atA] };
      const r = await missedRoute.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'a', weekStart: LAST, option: 'repeat' }) }));
      expect(r.status).toBe(200);
      near(centre(written[0].workouts[0]), 270);
      expect(written[0].weekStart).toBe(NOW);
    });
  });

  describe('the words that go along', () => {
    it('a day that is opened again: without the first one\'s paces', async () => {
      stored = { [`a|${NOW}`]: [{ ...ofA, name: 'טמפו 4:36', description: 'בקצב 4:36, נפגשים ב-19:30' }] };
      const { existingEdit } = await (await dayRoute.GET(new Request(`http://x?athleteId=a&date=${DAY}`))).json();
      expect(existingEdit.name).not.toMatch(/4:3/);
      expect(existingEdit.notes).toBe('נפגשים ב-19:30');
    });

    it('a length that is the same number as a pace stays', () => {
      // "ב" before it: at that pace, not for that long.
      expect(words({ description: '5 × 1 ק״מ ב-4:36 דק׳' }).description).toBe('5 × 1 ק״מ');
      expect(words({ description: '3 × ב-4:36 חזק' }).description).not.toContain('4:36');
      expect(words({ description: '3 × 4:30 דק׳' }).description).toBe('3 × 4:30 דק׳');
      for (const note of ['3 × 4:36 דק׳ חזק', '4:36 דקות חזק', '3x4:36', '3 × 4:36 min hard']) expect(words({ description: note }).description).toBe(note);
      expect(words({ description: 'חזק, 4:36' }).description).toBe('חזק');
      expect(words({ description: '3 × 1000 ב-4:36' }).description).toBe('3 × 1000');
    });

    const words = (o: Partial<ParsedWorkout>, sameTrainee = false, target: number | null = B) =>
      copyWorkout({ workout: { ...ofA, ...o }, sourceThresholdSec: A, targetThresholdSec: target, sameTrainee, mode: 'same' }).workout;

    it('another trainee does not read the first one\'s paces, and every other time stays', () => {
      expect(words({ description: 'טמפו בקצב 4:36, נפגשים ב-19:30' }).description).toBe('טמפו, נפגשים ב-19:30');
      expect(words({ description: 'בקצב 4:36' }, false, null).description).toBeUndefined();
      expect(words({ name: 'טמפו 4:30/km' }).name).not.toMatch(/4:30/);
      expect(words({ description: 'רגוע ויציב' }).description).toBe('רגוע ויציב');
    });

    it('for themselves the words stay', () => {
      expect(words({ description: 'טמפו בקצב 4:36' }, true).description).toBe('טמפו בקצב 4:36');
    });

    it('"by the level" is said only of whom it is true', () => {
      const copy = copyWorkout({ workout: { ...ofA, description: `${BAND_PACE_NOTE}\nרגוע` }, sourceThresholdSec: A, targetThresholdSec: B, mode: 'same' });
      expect(markBandPriced([copy], 'test')[0].description).toBe('רגוע');
      expect(markBandPriced([copy], 'band')[0].description).toBe(`${BAND_PACE_NOTE}\nרגוע`);
    });
  });
});
