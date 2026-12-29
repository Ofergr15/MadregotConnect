import { describe, expect, it } from 'vitest';
import type { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { validateAndFixStep } from '@/lib/ai/parser';
import { mergeGroupsToUnified, splitIntoGroups } from '@/lib/ai/splitGroups';
import { effortFromPace, effortPace, setPaceSpread, type BookStep } from '@/lib/academy/book-steps';
import { applyPaceAdjust, copyWorkout } from '@/lib/academy/coach-tools';
import { resolveIntensity, resolveLibraryWorkout } from '@/lib/academy/library';
import { kindShift, type PaceAdjust } from '@/lib/academy/pace-kinds';
import { pacedForSec, withPacedFor } from '@/lib/academy/paced-for';
import { readSentence } from '@/lib/academy/quick-words';
import { seniorFromWorkout } from '@/lib/academy/senior-pick';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { paceToMetersPerSecond } from '@/lib/garmin/pace';
import { COPY_LAST_WEEK_PACE_SHIFT_SEC } from '@/lib/plan-builder/constants';
import { unifyPacks } from '@/lib/plan-builder/from-packs';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { packPaces, setPackPaces } from '@/lib/plans/step-tree';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { serializeWatchWorkout } from '@/lib/watch/serialize';
import { formatPaceCell, rowsToWorkouts, workoutsToRows } from '@/lib/web-admin/plan-table';

/** What changes a pace, done twice, gives the pace it gave once. Every place is in the PR's table. */

const step = (min: number, max: number, more: Partial<WorkoutStep> = {}): WorkoutStep => ({
  order: 1, type: 'active', durationType: 'distance', durationValue: 4000, targetType: 'pace', targetPaceMinPerKm: min, targetPaceMaxPerKm: max, ...more } as WorkoutStep);
const day = (...steps: WorkoutStep[]): ParsedWorkout => ({ dayOfWeek: 2, name: 'x', steps } as ParsedWorkout);
const paces = (w: ParsedWorkout) => w.steps.map((s) => `${s.targetPaceMinPerKm}-${s.targetPaceMaxPerKm} ${s.notes ?? ''}`).join('|');
const centre = (w: ParsedWorkout) => (w.steps[0].targetPaceMinPerKm! + w.steps[0].targetPaceMaxPerKm!) / 2;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const THRESHOLDS = [215, 247, 270, 300, 333];
const UPDATES: PaceAdjust[] = [{}, { tempo: -3 }, { tempo: -10 }, { reps: -8, tempo: -5, easy: -3 }, { easy: 8 }, { tempo: 15 }, { zones: { threshold: 250 } }, { reps: -4, zones: { easy: 330 } }];
/** Every case that is not as it should be, so a failure says which. */
const wrong = (check: (T: number, update: PaceAdjust, sec: number) => string | null) => {
  const out: string[] = [];
  for (const T of THRESHOLDS) for (const update of UPDATES) for (let sec = 180; sec <= 420; sec += 3) {
    const said = check(T, update, sec);
    if (said) out.push(`threshold ${T} ${JSON.stringify(update)} ${sec}: ${said}`);
  }
  return out.slice(0, 5);
};
const again = <T,>(n: number, from: T, f: (x: T) => T): T[] => { const all = [from]; for (let i = 0; i < n; i++) all.push(f(all[i])); return all; };

describe('the pace update', () => {
  it('the same one twice, and another between: as after the first', () => {
    expect(wrong((T, update, sec) => {
      const once = applyPaceAdjust(withPacedFor(day(step(sec, sec + 10, { notes: clock(sec) })), T), T, update);
      const twice = applyPaceAdjust(once, T, update);
      const back = UPDATES.map((b) => applyPaceAdjust(applyPaceAdjust(once, T, b), T, update));
      return [twice, ...back].every((w) => paces(w) === paces(once)) ? null : 'moved';
    })).toEqual([]);
  });
  it('on and off again and again on a workout that does not say how far it was moved: it does not add up', () => {
    const lose = ({ pacedFor: _said, ...w }: ParsedWorkout) => w as ParsedWorkout;
    expect(wrong((T, update, sec) => {
      const all = again(8, day(step(sec, sec + 10)), (w) => lose(applyPaceAdjust(lose(applyPaceAdjust(w, T, update)), T, {}))).map(centre);
      return all.slice(3).every((c) => c === all[2]) ? null : all.join();
    })).toEqual([]);
  });
});

describe("a trainee's day", () => {
  it('opened and sent again, eight times: as it was sent first', () => {
    expect(wrong((T, update, sec) => {
      const send = (w: ParsedWorkout) => {
        const plain = applyPaceAdjust(w, T, {}), { steps } = seniorFromWorkout(plain, pacedForSec(plain) ?? T);
        return applyPaceAdjust(withPacedFor(resolveLibraryWorkout({ name: 'x', notes: null, steps }, { thresholdPaceSec: T, dayOfWeek: 2 })!, T), T, update);
      };
      const all = again(8, day(step(sec, sec + 10)), send).map(paces);
      return all.slice(2).every((p) => p === all[1]) ? null : all.join(' > ');
    })).toEqual([]);
  });
  it('copied to the same trainee, week after week: as the first copy', () => {
    expect(wrong((T, update, sec) => {
      const copy = (workout: ParsedWorkout) => copyWorkout({ workout, sourceThresholdSec: T, targetThresholdSec: T, targetAdjust: update, sameTrainee: true, mode: 'same' }).workout;
      const all = again(8, applyPaceAdjust(withPacedFor(day(step(sec, sec)), T), T, update), copy);
      return all.slice(2).every((w) => paces(w) === paces(all[1])) ? null : all.map(paces).join(' > ');
    })).toEqual([]);
  });
});

describe('a pace range in the workout book', () => {
  const effortOf = (steps: BookStep[]) => (steps[0] as Extract<BookStep, { kind: 'run' }>).effort!;
  it('the same ± pressed again: the same range, and the pace in its middle stays', () => {
    expect(wrong((T, update, sec) => {
      const run = [{ kind: 'run', role: 'main', length: null, effort: effortFromPace(sec, T, update) }] as BookStep[];
      const all = again(4, run, (s) => setPaceSpread(s, 0, 10, T, update)).map((s) => `${effortPace(effortOf(s), T, update)} ${JSON.stringify(effortOf(s).intensity)}`);
      return all.slice(2).every((p) => p === all[1]) ? null : all.join(' > ');
    })).toEqual([]);
  });
  it('±5, ±10, ±5, ±10: the pace is the one that was typed', () => {
    let run = [{ kind: 'run', role: 'main', length: null, effort: effortFromPace(180, 215) }] as BookStep[];
    const seen = [5, 10, 5, 10, 10, 10].map((by) => effortPace(effortOf(run = setPaceSpread(run, 0, by, 215)), 215));
    expect(seen).toEqual([180, 180, 180, 180, 180, 180]);
  });
  it('an update of a few seconds near the line between two kinds: ±5 is ±5', () => {
    // Threshold 5:00, tempo 10 faster: 4:49 is run as reps, 4:54 as tempo. Each end was moved by its own kind: 4:44 to 5:04.
    const run = [{ kind: 'run', role: 'main', length: null, effort: effortFromPace(289, 300, { tempo: -10 }) }] as BookStep[];
    const effort = effortOf(setPaceSpread(run, 0, 5, 300, { tempo: -10 }));
    expect(effortPace(effort, 300, { tempo: -10 })).toBe(289);
    expect(Math.round(300 / (effort.intensity.slowPct / 100) - 300 / (effort.intensity.fastPct / 100))).toBe(10);
  });
  /** What the watch gets for an effort, with the update in force. */
  const onWatch = (effort: ReturnType<typeof effortOf>, T: number, update: PaceAdjust) => {
    const { min, max } = resolveIntensity(T, effort.intensity), by = kindShift((min + max) / 2, T, update);
    return [min + by, max + by];
  };
  it('an update that slows the easy runs, on the line between easy and tempo: 3:47 ±10 is 3:37 to 3:57', () => {
    const run = [{ kind: 'run', role: 'main', length: null, effort: effortFromPace(227, 200, { easy: 10 }) }] as BookStep[];
    const effort = effortOf(setPaceSpread(run, 0, 10, 200, { easy: 10 }));
    expect([effortPace(effort, 200, { easy: 10 }), ...onWatch(effort, 200, { easy: 10 })]).toEqual([227, 217, 237]);
  });
  it('every threshold, pace, update and button: the pace stays, the ends are where they were asked, or the step stays as it is', () => {
    const bad: string[] = []; let kept = 0;
    for (const update of [...UPDATES, { easy: 10 }, { tempo: 10 }, { reps: -10, tempo: -10, easy: 5 }, { reps: 15, tempo: -15, easy: 15 }]) for (let T = 180; T <= 360; T += 5) for (let sec = 150; sec <= 480; sec++) for (const by of [0, 5, 10]) {
      const run = [{ kind: 'run', role: 'main', length: null, effort: effortFromPace(sec, T, update) }] as BookStep[];
      const is = effortPace(effortOf(run), T, update), out = setPaceSpread(run, 0, by, T, update), effort = effortOf(out);
      if (out === run) { kept++; continue; }
      const [fast, slow] = onWatch(effort, T, update);
      if (effortPace(effort, T, update) !== is || (by && (Math.abs(fast - is + by) > 1 || Math.abs(slow - is - by) > 1))) bad.push(`threshold ${T} ${JSON.stringify(update)} ${is} ±${by}: ${fast}-${slow}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
    // Threshold 4:45, easy 10 slower, 5:24 ±10: no band is run as 5:14 to 5:34 there.
    expect(kept).toBeLessThan(12);
  });
});

describe('packs', () => {
  const week = (): ParsedWeeklyPlan => ({ workouts: [day(step(240, 250, { group2Pace: { min: 250, max: 260 }, group3Pace: { min: 262, max: 272 }, notes: '4:00-4:10 (4:10-4:20) ((4:22-4:32))' }), step(300, 300))] });
  const all = (p: ReturnType<typeof splitIntoGroups>) => [p.group1, p.group2, p.group3].map((g) => g.workouts.map(paces));
  it('split for the packs, put together and split again (publish, open, publish): the same three paces', () => {
    const first = splitIntoGroups(week());
    expect(all(first).map((g) => g[0].split(' ')[0])).toEqual(['240-250', '250-260', '262-272']);
    for (const p of again(4, first, (g) => splitIntoGroups(mergeGroupsToUnified(g)))) expect(all(p)).toEqual(all(first));
    for (const p of again(4, first, (g) => splitIntoGroups(unifyPacks(g) as ParsedWeeklyPlan))) expect(all(p)).toEqual(all(first));
  });
  it("a pack's pace written twice, and the table's cell read and written twice: the same", () => {
    const s = week().workouts[0].steps[0];
    const once = setPackPaces(s, [{ min: 230, max: 235 }, { min: 240, max: 245 }, null]);
    expect(setPackPaces(once, packPaces(once)!)).toEqual(once);
    const tables = again(3, week().workouts, (w) => rowsToWorkouts(workoutsToRows(w), w)).map((w) => w[0].steps.map(formatPaceCell));
    for (const t of tables) expect(t).toEqual(tables[0]);
  });
  it('a plan read from text, checked twice: the same', () => {
    const once = { workouts: week().workouts.map((w) => ({ ...w, steps: w.steps.map(validateAndFixStep) })) };
    const twice = { workouts: once.workouts.map((w) => ({ ...w, steps: w.steps.map(validateAndFixStep) })) };
    expect(twice).toEqual(once);
    expect(normalizeParsedWorkouts(normalizeParsedWorkouts(once))).toEqual(normalizeParsedWorkouts(once));
  });
  it("last week's paces are copied as they are", () => expect(COPY_LAST_WEEK_PACE_SHIFT_SEC).toBe(0));
  it('sent again, to Garmin and to the iPhone: the same steps, and the stored week is not touched', () => {
    const stored = normalizeParsedWorkouts(splitIntoGroups(week())), before = JSON.stringify(stored);
    const send = () => { const [w] = withGroupPaces(stored.group2.workouts, stored); return [convertToGarminWorkout(w, {} as never, { paceTarget: true }), serializeWatchWorkout(w, { alerts: true })]; };
    expect(send()).toEqual(send());
    const [w] = withGroupPaces(stored.group2.workouts, stored);
    expect(withGroupPaces([w], stored)).toEqual([w]);
    expect(JSON.stringify(stored)).toBe(before);
  });
});

describe('units', () => {
  it('seconds a km to metres a second and back: the same second', () => {
    for (let sec = 120; sec <= 720; sec++) expect(Math.round(1000 / paceToMetersPerSecond(sec))).toBe(sec);
    for (let sec = 120; sec <= 720; sec++) expect(Math.round(1000 / (Math.round(paceToMetersPerSecond(sec) * 1000) / 1000))).toBe(sec);
  });
  it('a pace a mile becomes one a km, once', () => {
    const said = readSentence('5 km at 7:00 per mile').text;
    expect(said).toContain('4:21');
    expect(readSentence(said).text).toContain('4:21');
  });
});
