import type { AutoFix, WorkoutStep } from '@/lib/ai/types';
import { stripPaceText, type StepOrigin } from '@/lib/plans/step-tree';

// An editor shows less than a step holds: the planner page shows one list for three packs, the
// workouts table shows a row of cells. Building the step again from what was shown loses the rest.
// So an edit is read as a difference: `was` = the step as the editor opened it, `now` = as it left
// it, and only what changed between them is written on the step that is stored.
// Which step is which is never read from how it looks: the editor says where each one came from.

/** Key order, and absent against null, say nothing about a session. */
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y != null).sort(([p], [q]) => (p < q ? -1 : 1))) : x)) ?? 'null';
export const sameContent = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

type Loose = Record<string, unknown>;
/** A repeat's own type and length only mirror its first step (step-tree stripIds). */
const MIRROR = ['type', 'durationType', 'durationValue'];
/** What the step is run at: one thing, so an edit never leaves half of the old and half of the new. */
const TARGET = ['targetType', 'targetZone', 'targetPaceMinPerKm', 'targetPaceMaxPerKm', 'group2Pace', 'group3Pace',
  'targetHrMinPct', 'targetHrMaxPct', 'group2HeartRate', 'group3HeartRate'];

const isBlock = (s: WorkoutStep): boolean => !!s.repeatSteps?.length;
const bare = (s: WorkoutStep): Loose => {
  const out: Loose = { ...s };
  delete out.order;
  if (isBlock(s)) { for (const k of MIRROR) delete out[k]; out.repeatSteps = s.repeatSteps!.map(bare); }
  return out;
};
export const sameSteps = (a: WorkoutStep[], b: WorkoutStep[]): boolean => sameContent(a.map(bare), b.map(bare));

/** The same steps in the same places, whatever is in them. */
export const sameShape = (a: WorkoutStep[], b: WorkoutStep[]): boolean => a.length === b.length
  && a.every((s, i) => isBlock(s) === isBlock(b[i]) && (!isBlock(s) || sameShape(s.repeatSteps!, b[i].repeatSteps!)));

/**
 * The coach changed something the one list can't show for every pack: this pack's steps, or this value
 * of a step, are its own. Nothing is written; the coach is told where to change it.
 */
export class PackStepsDiffer extends Error {
  code = 'pack_steps_differ' as const;
  /** The packs (2, 3) whose steps are not pack 1's, when it is known. */
  constructor(readonly packs: number[] = []) { super('pack_steps_differ'); }
}
const words = (s: WorkoutStep) => (s.notes ? stripPaceText(s.notes) ?? '' : '');

const at = (steps: WorkoutStep[], path: number[]): WorkoutStep | undefined =>
  path.slice(1).reduce<WorkoutStep | undefined>((s, i) => s?.repeatSteps?.[i], steps[path[0]]);
const samePath = (a: number[] | null, b: number[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
const inPlace = (steps: WorkoutStep[], path: number[] = []): StepOrigin[] => steps.map((s, i) => (
  { from: [...path, i], ...(isBlock(s) ? { inner: inPlace(s.repeatSteps!, [...path, i]) } : {}) }));
/** Nothing was added, removed or moved. (Two steps can look the same and differ in a pack, so this is not `sameSteps`.) */
const unmoved = (origins: StepOrigin[], was: WorkoutStep[], path: number[] = []): boolean => origins.length === was.length
  && origins.every((o, i) => samePath(o.from, [...path, i]) && unmoved(o.inner ?? [], was[i].repeatSteps ?? [], [...path, i]));
export const sameEdit = (was: WorkoutStep[], now: WorkoutStep[], origins?: StepOrigin[]): boolean =>
  sameSteps(was, now) && (!origins || unmoved(origins, was));

function mirror(block: Loose, inner: WorkoutStep[]) {
  const first = inner[0] as unknown as Loose | undefined;
  if (first) for (const k of MIRROR) { if (first[k] == null) delete block[k]; else block[k] = first[k]; }
}

interface Edit { stored: WorkoutStep[]; was: WorkoutStep[]; strict: boolean; all?: { was: WorkoutStep[]; now: WorkoutStep[] } }

function carryStep(e: Edit, now: WorkoutStep, origin: StepOrigin, path: number[]): WorkoutStep {
  const order = path[path.length - 1] + 1;
  const inner = isBlock(now) ? now.repeatSteps!.map((s, i) => carryStep(e, s, origin.inner?.[i] ?? { from: null }, [...path, i])) : null;
  const [stored, was] = origin.from ? [at(e.stored, origin.from), at(e.was, origin.from)] : [];
  if (!stored || !was) { // a new step, the same for every pack; what was put inside a new repeat is not new
    const out = { ...now, order } as unknown as Loose;
    if (inner) { out.repeatSteps = inner; mirror(out, inner); }
    return out as unknown as WorkoutStep;
  }
  if (isBlock(stored) !== isBlock(was) || isBlock(was) !== isBlock(now)) throw new PackStepsDiffer();
  const [out, w, n] = [{ ...stored } as unknown as Loose, was as unknown as Loose, now as unknown as Loose];
  // What was shown is not what this pack has: the change was made on another pack's value.
  const own = (k: string) => { if (e.strict && !sameContent(out[k], w[k])) throw new PackStepsDiffer(); };
  const take = (k: string) => { if (n[k] == null) delete out[k]; else out[k] = n[k]; };
  const newTarget = TARGET.some((k) => !sameContent(w[k], n[k]));
  if (newTarget) { own('targetZone'); TARGET.forEach(take); }
  // The editor takes the pace out of the note when a pace is edited. If it was another pack's, this one's note stays.
  const [allWas, allNow] = e.all && !newTarget && words(was) === words(now) ? [at(e.all.was, origin.from!), at(e.all.now, path)] as unknown as Loose[] : [];
  const othersPace = !!allWas && !!allNow && TARGET.some((k) => !sameContent(allWas[k], allNow[k]));
  if (othersPace) {
    // nothing of this pack's was touched
  } else if (!sameContent(was.notes, now.notes)) {
    if (words(stored) !== words(was)) own('notes');
    take('notes');
  } else if (newTarget && stored.notes) { // the pace in its words is the old one
    const rest = words(stored);
    if (rest) out.notes = rest; else delete out.notes;
  }
  for (const k of new Set([...Object.keys(w), ...Object.keys(n)])) {
    if (k === 'order' || k === 'notes' || k === 'repeatSteps' || TARGET.includes(k) || (inner && MIRROR.includes(k))) continue;
    if (!sameContent(w[k], n[k])) { own(k); take(k); }
  }
  if (inner && (inner.length !== stored.repeatSteps!.length || inner.some((s, i) => s !== stored.repeatSteps![i]))) {
    out.repeatSteps = inner;
    mirror(out, inner);
  }
  const moved = !samePath(origin.from, path);
  if (moved) out.order = order;
  return !moved && sameContent(out, stored) ? stored : out as unknown as WorkoutStep;
}

/**
 * The coach's edit (`was` → `now`), written on the stored steps. `stored` and `was` have the same shape.
 * `origins`: where each step of `now` was in `was`; without it every step is taken to be in its place.
 * `strict`: throw PackStepsDiffer rather than write over a value the editor did not show, or guess.
 * `all`: the edit on the one list of all three packs, when `was` and `now` are one pack's part of it.
 */
export function carrySteps(stored: WorkoutStep[], was: WorkoutStep[], now: WorkoutStep[], origins?: StepOrigin[], strict = false, all?: Edit['all']): WorkoutStep[] {
  if (sameEdit(was, now, origins)) return stored;
  if (!origins && strict && !sameShape(was, now)) throw new PackStepsDiffer();
  const from = origins ?? inPlace(now);
  return now.map((s, i) => carryStep({ stored, was, strict, all }, s, from[i] ?? { from: null }, [i]));
}

/** Import fixes name their step by its path; each follows its step, and goes with a deleted one. */
export function carryFixes(fixes: AutoFix[], origins: StepOrigin[]): AutoFix[] {
  const to = (path: number[], list: StepOrigin[], here: number[] = []): number[] | null => {
    for (let i = 0; i < list.length; i++) {
      if (samePath(list[i].from, path)) return [...here, i];
      const deep = to(path, list[i].inner ?? [], [...here, i]);
      if (deep) return deep;
    }
    return null;
  };
  return fixes.flatMap((f) => { const p = to(f.stepPath, origins); return p ? [{ ...f, stepPath: p }] : []; });
}
