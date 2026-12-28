import type { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { markChosen } from '@/lib/plans/marked-workout';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { byPlace } from '@/lib/plans/day-order';
import { workoutsOf } from '@/lib/plans/week-guard';
import { contentVersion } from './week-version';

const partOf = (w: ParsedWorkout) => Number(/^day-\d-part-(\d+)/.exec(w.workoutKey ?? '')?.[1] ?? w.partIndex ?? 1);
const hasSteps = (w: ParsedWorkout) => !!w.steps?.length;

/** One piece of the main part: how many times, and the metres and seconds of one. `set` = it is in a repeat. */
interface Piece { times: number; metres: number; seconds: number; set: boolean; interval: boolean }
/** What a workout asks for, whatever its words and paces: which kinds of step it has, the metres and seconds that are run, and its pieces in order. */
function shapeOf(w: ParsedWorkout) {
  const kinds = new Set<string>();
  const pieces: Piece[] = [];
  let metres = 0, seconds = 0;
  const add = (steps: WorkoutStep[], times: number) => {
    for (const s of steps) {
      if (s.repeatSteps?.length) {
        const n = Math.max(1, s.repeatCount ?? 1);
        if (n > 1) kinds.add('repeat');
        add(s.repeatSteps, times * n);
      } else if (s.type !== 'rest' && s.type !== 'recovery') {
        kinds.add(s.type === 'interval' ? 'active' : s.type);
        const m = s.durationType === 'distance' ? s.durationValue ?? 0 : 0, sec = s.durationType === 'time' ? s.durationValue ?? 0 : 0;
        metres += times * m;
        seconds += times * sec;
        if (s.type !== 'warmup' && s.type !== 'cooldown') pieces.push({ times, metres: m, seconds: sec, set: times > 1, interval: s.type === 'interval' });
      }
    }
  };
  add(w.steps ?? [], 1);
  return { kinds: [...kinds].sort().join(), metres, seconds, pieces };
}
const NEAR = 0.1;
const apart = (p: number, q: number) => (p === q ? 0 : Math.abs(p - q) / Math.max(p, q));
/** Two or more intervals one after the other, with no repeat: a pyramid. */
const isPyramid = (pieces: Piece[]) => pieces.filter((x) => x.interval && !x.set).length > 1;
/** The same sets in the same order: as many times or one apart, and each of the same length within 10%. In a pyramid every piece counts. */
function sameSets(a: Piece[], b: Piece[]): boolean {
  const all = isPyramid(a) || isPyramid(b);
  const [x, y] = [a, b].map((list) => list.filter((p) => all || p.set));
  return x.length === y.length && x.every((p, i) => Math.abs(p.times - y[i].times) <= 1 && apart(p.metres, y[i].metres) <= NEAR && apart(p.seconds, y[i].seconds) <= NEAR);
}
/**
 * How far a workout that was read again is from one that is out, 0 to NEAR; null = another workout. A reading varies by a word or a
 * pace each time, so those don't count: the kinds of step must be the same, the metres and the minutes within 10%, and the sets
 * the same ones (10×400 is not 5×800). With neither said there is nothing to go by but the name.
 */
export function readAgain(a: ParsedWorkout, b: ParsedWorkout): number | null {
  const x = shapeOf(a), y = shapeOf(b);
  if (x.kinds !== y.kinds || !sameSets(x.pieces, y.pieces)) return null;
  if (![x.metres, x.seconds, y.metres, y.seconds].some(Boolean)) return (a.name ?? '').trim() === (b.name ?? '').trim() ? 0 : null;
  const far = Math.max(apart(x.metres, y.metres), apart(x.seconds, y.seconds));
  return far <= NEAR ? far : null;
}

/**
 * A week made of other workouts (last week's), put over one that was out: its part numbers are those of the week it came from, and
 * a number is part of the key by which a watch and a run are known. So on a day of `used` (day → the highest number a workout of it
 * ever had, ./last-parts), a copied workout does not take a number that was used, unless it is that very workout:
 *   · the same content as the one that had a number there last (`out`, newest first) → that one's number and kind, so its key;
 *   · else a number above every used one, in the order of the day.
 * The day is still shown in the order it came in: where the new numbers say another one, each workout of it gets its `dayPlace`.
 * A day that used none, and a day in which nothing has to change, stays exactly as it came. A row with no steps (rest) is not sent
 * and used none. Pure.
 *
 * `reading`: the week was read again from its own photo, file or text, which is mostly a correction of the week that is out. Then the
 * nearest workout by `readAgain` (of the week that is out, then of those before it) is the same one too, each number once, and it also keeps the coach's mark: the one in `reading.marks`
 * (the week as it stands now, a draft of it), else the one that went out.
 */
export function freeCopiedParts(copied: ParsedWeeklyPlan, out: unknown[], used: ReadonlyMap<number, number>, reading?: { marks?: unknown }): ParsedWeeklyPlan {
  const list = copied.workouts;
  const now = workoutsOf(normalizeParsedWorkouts({ workouts: list }));
  const runsOf = (week: unknown) => {
    const w = normalizeParsedWorkouts(week) as { workouts?: unknown; group1?: unknown } | null;
    return workoutsOf(Array.isArray(w?.workouts) ? w : w?.group1).filter(hasSteps);
  };
  const weeks = out.map(runsOf);
  const marks = reading?.marks ? runsOf(reading.marks) : [];
  const next = [...list];
  for (const [day, top] of used) {
    const at = list.flatMap((w, i) => (w.dayOfWeek === day ? [i] : []));
    const runs = at.filter((i) => hasSteps(list[i]));
    if (!top || !runs.length) continue;

    // Who had each number last.
    const holders = new Map<number, ParsedWorkout>();
    for (const week of weeks) for (const w of week) if (w.dayOfWeek === day && partOf(w) <= top && !holders.has(partOf(w))) holders.set(partOf(w), w);

    const part = new Map<number, number>();
    const same = new Map<number, ParsedWorkout>();
    const keep = (i: number, n: number | undefined, is = (a: ParsedWorkout, b: ParsedWorkout) => contentVersion(a) === contentVersion(b)) => {
      const holder = n === undefined ? undefined : holders.get(n);
      if (!holder || same.has(i) || !is(holder, now[i])) return;
      holders.delete(n!);
      same.set(i, holder);
      part.set(i, n!);
    };
    for (const i of runs) keep(i, partOf(now[i]));
    for (const i of runs) for (const n of [...holders.keys()].sort((a, b) => a - b)) keep(i, n);
    if (reading) {
      const name = (w: ParsedWorkout) => (w.name ?? '').trim();
      const near = runs.flatMap((i) => [...holders].flatMap(([n, holder]) => {
        const far = readAgain(holder, now[i]);
        return far === null ? [] : [{ i, n, order: [Number(!weeks[0]?.includes(holder)), far, Number(name(holder) !== name(now[i])), Math.abs(n - partOf(now[i])), n, i] }];
      }));
      near.sort((a, b) => a.order.map((v, k) => v - b.order[k]).find((v) => v) ?? 0);
      for (const { i, n } of near) keep(i, n, () => true);
    }

    const others = runs.filter((i) => !same.has(i));
    if (others.every((i) => partOf(now[i]) > top)) for (const i of others) part.set(i, partOf(now[i]));
    else others.forEach((i, n) => part.set(i, top + 1 + n));
    // A row of rest only has to have a number of its own.
    let last = Math.max(top, ...part.values());
    for (const i of at) if (!part.has(i)) part.set(i, [...part.values()].includes(partOf(now[i])) ? ++last : partOf(now[i]));

    const kind = (i: number) => same.get(i)?.partKind ?? now[i].partKind;
    if (reading) for (const [i, holder] of same) {
      const here = marks.find((w) => w.dayOfWeek === day && partOf(w) === part.get(i) && (contentVersion(w) === contentVersion(now[i]) || readAgain(w, now[i]) !== null));
      const mark = [here, holder].find(markChosen);
      if (mark && !markChosen(list[i])) next[i] = { ...list[i], important: mark.important };
    }
    if (at.every((i) => part.get(i) === partOf(now[i]) && kind(i) === now[i].partKind)) continue;
    for (const i of at) {
      if (part.get(i) === list[i].partIndex && part.get(i) === partOf(now[i]) && kind(i) === now[i].partKind) continue;
      const { workoutKey: _key, originalKey: _was, ...w } = next[i];
      next[i] = { ...w, partIndex: part.get(i), ...(same.has(i) ? { partKind: kind(i) } : {}) };
    }
    // The order it came in, by the places and the numbers it had then. The old places are of the old numbers.
    const shown = [...at].sort((i, j) => byPlace(now[i], now[j]) || i - j);
    const agrees = shown.every((i, k) => !k || part.get(shown[k - 1])! < part.get(i)!);
    shown.forEach((i, k) => {
      const { dayPlace: old, ...w } = next[i];
      if (!agrees) next[i] = { ...w, partIndex: part.get(i), dayPlace: { day, part: part.get(i)!, place: k + 1 } };
      else if (old) next[i] = w;
    });
  }
  return next.some((w, i) => w !== list[i]) ? { ...copied, workouts: next } : copied;
}
