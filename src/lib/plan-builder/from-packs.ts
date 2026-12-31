import type { GroupedWeeklyPlans, ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { mergeGroupsToUnified, splitIntoGroups } from '@/lib/ai/splitGroups';
import { bodyOfRow } from './pack-weeks';

/**
 * A WEB-PLANNER WEEK, AS THE BUILDER HOLDS ONE.
 *
 * The web planner stores a week as three lists, one per pack; the builder edits one list whose steps
 * carry every pack's pace. The builder used to take pack 1's list as that list, so the first
 * save-and-publish of a web-planner week put pack 1's paces on everybody and the other two were gone.
 *
 * The three are folded with the planner's own inverse of its split (lib/ai/splitGroups), and the
 * result is split again and compared: only a fold that gives every pack back exactly what it had is
 * used. `'differ'` = the packs' weeks are not one week at three paces (a pack has a session of its
 * own, or an empty list); one list can't hold that, and the caller must refuse rather than lose it.
 */

/** A pace, or a range of them, as lib/ai/splitGroups reads it. */
const PACE = /\d+:\d{2}(?:\s*[-–—]\s*\d+:\d{2})?/g;

/** "4:15 ג׳ל" / "4:25 ג׳ל" / "4:35 ג׳ל" → "4:15 (4:25) ((4:35)) ג׳ל". Null when more than the paces differ. */
export function foldNotes(a: string, b: string, c: string): string | null {
  if (a === b && a === c) return a;
  const words = (s: string) => s.split(PACE).join('\u0000');
  if (words(a) !== words(b) || words(a) !== words(c)) return null;
  const [pb, pc] = [b.match(PACE) ?? [], c.match(PACE) ?? []];
  let i = 0;
  return a.replace(PACE, (p) => { const [y, z] = [pb[i], pc[i]]; i++; return p === y && p === z ? p : `${p} (${y}) ((${z}))`; });
}

function withNotes(step: WorkoutStep, s1: WorkoutStep, s2: WorkoutStep, s3: WorkoutStep): WorkoutStep {
  const out = { ...step };
  if (s1.notes !== s2.notes || s1.notes !== s3.notes) {
    const folded = foldNotes(s1.notes ?? '', s2.notes ?? '', s3.notes ?? '');
    if (folded !== null) out.notes = folded;
  }
  if (step.repeatSteps) {
    out.repeatSteps = step.repeatSteps.map((s, i) => withNotes(s, s1.repeatSteps?.[i] ?? s, s2.repeatSteps?.[i] ?? s, s3.repeatSteps?.[i] ?? s));
  }
  return out;
}

/** Key order and absent-vs-null say nothing about a session. */
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y != null).sort(([p], [q]) => (p < q ? -1 : 1))) : x));
const content = (ws: ParsedWorkout[]) => canonical(ws.map((w) => [w.dayOfWeek, w.name, w.description || null, w.steps ?? []]));
export const sameWeek = (a: ParsedWorkout[], b: ParsedWorkout[]) => content(a) === content(b);

/**
 * A step some packs run at a pace (or heart rate) and others without: the web planner's list can say
 * so, but the builder and the app read a missing value as "the same as pack 1", so it never goes there.
 */
const uneven = (steps: WorkoutStep[]): boolean => steps.some((s) => [
  [s.targetPaceMinPerKm, s.group2Pace, s.group3Pace] as const, [s.targetHrMinPct, s.group2HeartRate, s.group3HeartRate] as const,
].some(([first, ...others]) => others.some((o) => !!o && (first == null || o.min == null))) || uneven(s.repeatSteps ?? []));

/** The one list for a stored club week. Null = no week here. A week already stored as one list is returned as it is. */
export function unifyPacks(stored: unknown): ParsedWeeklyPlan | 'differ' | null {
  if (!stored || typeof stored !== 'object') return null;
  if (Array.isArray((stored as { workouts?: unknown }).workouts)) return stored as ParsedWeeklyPlan;
  const layered = bodyOfRow(stored, sameWeek);
  if (layered) return layered;
  const lists = ([1, 2, 3] as const).map((n) => (stored as Record<string, { workouts?: ParsedWorkout[] } | undefined>)[`group${n}`]?.workouts);
  const first = lists.find(Array.isArray);
  if (!first) return null;
  // A pack with no list of its own is shown the first one stored (lib/plans/workout-parsing extractWorkouts).
  const [g1, g2, g3] = lists.map((l) => (l ?? first).map((w) => ({ ...w, steps: w.steps ?? [] })));
  if (g1.length !== g2.length || g1.length !== g3.length) return 'differ';
  const grouped: GroupedWeeklyPlans = { group1: { workouts: g1 }, group2: { workouts: g2 }, group3: { workouts: g3 } };
  const one: ParsedWeeklyPlan = {
    // A pack's board image shows that pack's paces, so none of them belongs on the shared list.
    workouts: mergeGroupsToUnified(grouped).workouts.map(({ clipboardImageUrl: _image, clipboardText: _text, ...w }, i) => ({
      ...w, steps: w.steps.map((s, j) => withNotes(s, g1[i].steps[j], g2[i].steps[j] ?? s, g3[i].steps[j] ?? s)),
    })),
  };
  if (one.workouts.some((w) => uneven(w.steps))) return 'differ';
  const back = splitIntoGroups(one);
  return sameWeek(back.group1.workouts, g1) && sameWeek(back.group2.workouts, g2) && sameWeek(back.group3.workouts, g3) ? one : 'differ';
}

/** The packs that have workouts of their own in a week stored as three lists (the web planner's shape). [] = one list. */
export function packsWithLists(stored: unknown): number[] {
  if (!stored || typeof stored !== 'object' || Array.isArray((stored as { workouts?: unknown }).workouts)) return [];
  return [1, 2, 3].filter((n) => !!(stored as Record<string, { workouts?: unknown[] } | undefined>)[`group${n}`]?.workouts?.length);
}

/** What a save carries for a week the web planner stored and nobody sent. A page that sends neither saves as before. */
export interface ReplaceUnsent { asksBeforeReplace?: boolean; replaceUnsent?: boolean }

/** There is such a week, and the app can ask about it: nothing was saved. */
export class UnsentWeek extends Error {
  code = 'unsent_week' as const;
  constructor(public week: string, public packs: number[]) { super('לשבוע הזה שמורה באתר תוכנית לפי דבוקות שעוד לא נשלחה. שמירה מכאן תחליף אותה.'); }
}

/** The builder can't hold this week without losing a pack's sessions: nothing was saved or published. */
export class PacksDiffer extends Error {
  code = 'packs_differ' as const;
  constructor() { super('בשבוע הזה יש לדבוקות אימונים שונים, ושמירה מכאן הייתה מוחקת את האימונים של דבוקות 2 ו־3. אפשר לערוך אותו במתכנן באתר.'); }
}
