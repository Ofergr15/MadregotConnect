import type { ParsedWorkout } from '@/lib/ai/types';
import { workoutVersion } from '@/lib/plan-builder/week-version';
import { markChosen } from './marked-workout';
import { normalizeWorkoutParts } from './normalize-plan';
import { classifyWorkout } from './session-summary';

const PACKS = ['group1', 'group2', 'group3'] as const;
type Week = Partial<Record<(typeof PACKS)[number], { workouts?: ParsedWorkout[] }>> & { workouts?: ParsedWorkout[] };
const listOf = (week: unknown, pack: (typeof PACKS)[number]): ParsedWorkout[] => {
  const w = week as Week | null | undefined;
  const list = Array.isArray(w?.workouts) ? w.workouts : w?.[pack]?.workouts ?? w?.group1?.workouts;
  return Array.isArray(list) ? list.filter(Boolean) : [];
};

/** The same slot of the day, and still that workout: its name, or its kind. Another workout put there is a new one. */
const alike = (a: ParsedWorkout, b: ParsedWorkout): boolean => {
  if (a.workoutKey !== b.workoutKey) return false;
  if ((a.name ?? '').trim() === (b.name ?? '').trim()) return true;
  try { return classifyWorkout({ ...a, steps: a.steps ?? [] }) === classifyWorkout({ ...b, steps: b.steps ?? [] }); } catch { return false; }
};

function carryList(stored: ParsedWorkout[], incoming: ParsedWorkout[]): ParsedWorkout[] {
  if (!stored.some(markChosen) || incoming.every(markChosen)) return incoming;
  const was = normalizeWorkoutParts({ workouts: stored }).workouts, now = normalizeWorkoutParts({ workouts: incoming }).workouts;
  const versions = was.map(workoutVersion), mine = now.map(workoutVersion);
  const from = new Map<number, number>();
  const taken = new Set<number>();
  // The untouched ones first, then the edited, then one that only moved to another day.
  const passes: Array<(i: number, j: number) => boolean> = [
    (i, j) => now[i].dayOfWeek === was[j].dayOfWeek && mine[i] === versions[j],
    (i, j) => alike(now[i], was[j]),
    (i, j) => mine[i] === versions[j],
  ];
  for (const same of passes) {
    now.forEach((_, i) => {
      if (from.has(i)) return;
      const j = was.findIndex((_w, k) => !taken.has(k) && same(i, k));
      if (j >= 0) { from.set(i, j); taken.add(j); }
    });
  }
  return incoming.map((w, i) => {
    const old = from.has(i) ? was[from.get(i)!] : null;
    return !markChosen(w) && markChosen(old) ? { ...w, important: old.important } : w;
  });
}

/**
 * A week about to be stored over `stored`, by whoever: a workout that came WITHOUT the mark keeps the one it has there.
 * An app or an open page from before the mark saves the week without it, and must not take it off unasked. A page that
 * knows it sends true or false. Either shape of week; the same object back when there is nothing to carry.
 */
export function carryMark<T>(stored: unknown, incoming: T): T {
  const week = incoming as unknown as Week | null;
  if (!stored || !week || typeof week !== 'object') return incoming;
  if (Array.isArray(week.workouts)) {
    const workouts = carryList(listOf(stored, 'group1'), week.workouts);
    return workouts === week.workouts ? incoming : { ...incoming, workouts };
  }
  let out = week;
  for (const pack of PACKS) {
    const list = week[pack]?.workouts;
    if (!Array.isArray(list)) continue;
    const workouts = carryList(listOf(stored, pack), list);
    if (workouts !== list) out = { ...out, [pack]: { ...week[pack], workouts } };
  }
  return out as unknown as T;
}

/** Is there a workout here that came without the mark? */
export const lacksMark = (workouts: ParsedWorkout[] | undefined): boolean => (workouts ?? []).some((w) => !markChosen(w));
