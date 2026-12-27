/**
 * Roi 12.12 item 10 — the coach's pack switcher: every pack with this week's plan, the
 * paces in the club notation `3:30 (3:40) ((3:50))`, and what to send to push a library
 * workout (T122) to one pack. Flag `coach_packs_overview` (club scope, default off).
 *
 * The overview is built from what is stored: `weekly_plans.parsed_workouts` for the group-wide
 * plan of the display week (`getDisplayWeekStart`), split per pack (`group1/2/3`) or flat. A
 * pack is a `groups` row; its number comes from `resolveGroup()` — never re-derived here.
 */
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { groupPaceTokens, joinGroupPaces, stepPaceTokens } from '@/lib/garmin/pace';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { resolveGroup } from '@/lib/utils';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

export const COACH_PACKS_FEATURE = 'coach_packs_overview' as const;

/** Is the overview on for the club? Club scope; a failed read is OFF. */
export async function coachPacksOn(db?: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([COACH_PACKS_FEATURE], db as never);
    if (failed) return false;
    return resolveClubScope(COACH_PACKS_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

export interface OverviewStep { name: string; paceText: string | null }
export interface OverviewDay {
  dayOfWeek: number;
  date: string;
  name: string;
  workoutKey: string | null;
  /** Every pace of the session in club notation, one per paced step: "4:15 (4:25) ((4:35))". */
  paceText: string | null;
  steps: OverviewStep[];
}
export interface OverviewPack {
  id: string;
  name: string;
  /** 1–3 from resolveGroup(); 0 when the name maps to no pack. */
  index: number;
  displayName: string;
  hex: string;
  memberCount: number;
  /** This pack's own copy of the week (its own pace only). */
  days: Array<{ dayOfWeek: number; date: string; name: string; workoutKey: string | null; paceText: string | null }>;
  /** What POST /api/coach/packs/overview needs besides the library item and the date. */
  push: { packId: string; athleteCount: number };
}
export interface PacksOverview {
  weekStart: string;
  planId: string | null;
  hasPlan: boolean;
  /** The week as the club sees it, every pack's pace in each step. */
  days: OverviewDay[];
  packs: OverviewPack[];
  /** A library workout saved for the whole club goes out with the chosen pack's own paces (POST). An older server sent pack 1's. */
  splitsClubWorkouts: true;
}

/** The pack's number on the switcher, and the copy a send to it takes: one answer for both, 0 when its name maps to no pack. */
export function packIndex(name: string | null | undefined): 0 | 1 | 2 | 3 {
  const { index } = resolveGroup(name);
  return index >= 0 && index <= 2 ? ((index + 1) as 1 | 2 | 3) : 0;
}

const stepName = (s: WorkoutStep) => String((s as { name?: string }).name ?? s.type ?? '');

/** One step's pace in club notation, from `groupPaces` when the three packs were joined, else the step. */
export function stepPaceText(step: WorkoutStep): string | null {
  const gp = (step as { groupPaces?: Array<{ min: number; max: number }> }).groupPaces;
  const tokens = gp && gp.length === 3 ? groupPaceTokens(gp[0], gp[1], gp[2]) : stepPaceTokens(step as never);
  const text = joinGroupPaces(tokens);
  return text || null;
}

function flatSteps(steps: WorkoutStep[]): WorkoutStep[] {
  return steps.flatMap((s) => (s.repeatSteps?.length ? flatSteps(s.repeatSteps) : [s]));
}

function sessionPaceText(w: ParsedWorkout): string | null {
  const texts = [...new Set(flatSteps(w.steps || []).map(stepPaceText).filter((t): t is string => !!t))];
  return texts.length ? texts.join(' · ') : null;
}

/** The stored plan as one copy per pack key, plus the club's view (every pack's pace on each step). */
export function overviewDays(stored: unknown, weekStart: string): { club: OverviewDay[]; byPack: Record<1 | 2 | 3, ParsedWorkout[]> } {
  const empty = { club: [], byPack: { 1: [], 2: [], 3: [] } as Record<1 | 2 | 3, ParsedWorkout[]> };
  if (!stored || typeof stored !== 'object') return empty;
  let byPack: Record<1 | 2 | 3, ParsedWorkout[]>;
  let base: ParsedWorkout[];
  if ('group1' in (stored as object)) {
    const g = normalizeParsedWorkouts(stored as never) as Record<string, { workouts?: ParsedWorkout[] }>;
    byPack = { 1: g.group1?.workouts ?? [], 2: g.group2?.workouts ?? [], 3: g.group3?.workouts ?? [] };
    base = withGroupPaces(byPack[1], stored);
  } else {
    const flat = ((stored as { workouts?: ParsedWorkout[] }).workouts ?? []) as ParsedWorkout[];
    byPack = { 1: flat, 2: flat, 3: flat };
    base = flat;
  }
  const club = base
    .filter((w) => Number.isInteger(w.dayOfWeek))
    .map((w) => ({
      dayOfWeek: w.dayOfWeek,
      date: planDayKey(weekStart, w.dayOfWeek),
      name: w.name ?? '',
      workoutKey: w.workoutKey ?? null,
      paceText: sessionPaceText(w),
      steps: flatSteps(w.steps || []).map((s) => ({ name: stepName(s), paceText: stepPaceText(s) })),
    }))
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek);
  return { club, byPack };
}

export function buildOverview(input: {
  weekStart: string;
  plan: { id: string; parsed_workouts: unknown } | null;
  groups: Array<{ id: string; name: string | null }>;
  memberCounts: Map<string, number>;
  /** How many a send goes to, when that is not the same number (packs/counted.ts). */
  sendCounts?: Map<string, number>;
}): PacksOverview {
  const { club, byPack } = overviewDays(input.plan?.parsed_workouts ?? null, input.weekStart);
  const packs = input.groups.map((g): OverviewPack => {
    const r = resolveGroup(g.name);
    const index = packIndex(g.name);
    const own = index ? byPack[index as 1 | 2 | 3] : [];
    return {
      id: g.id,
      name: g.name ?? '',
      index,
      displayName: r.displayName,
      hex: r.hex,
      memberCount: input.memberCounts.get(g.id) ?? 0,
      days: own
        .filter((w) => Number.isInteger(w.dayOfWeek))
        .map((w) => ({ dayOfWeek: w.dayOfWeek, date: planDayKey(input.weekStart, w.dayOfWeek), name: w.name ?? '', workoutKey: w.workoutKey ?? null, paceText: sessionPaceText(w) }))
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek),
      push: { packId: g.id, athleteCount: (input.sendCounts ?? input.memberCounts).get(g.id) ?? 0 },
    };
  }).sort((a, b) => (a.index || 9) - (b.index || 9) || a.name.localeCompare(b.name));
  return { weekStart: input.weekStart, planId: input.plan?.id ?? null, hasPlan: !!input.plan, days: club, packs, splitsClubWorkouts: true };
}

/** The library workout placed on a date: the stored copy with that date's day of week. */
export function workoutForDate(workout: Record<string, unknown>, date: string): ParsedWorkout {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  return { ...(workout as unknown as ParsedWorkout), dayOfWeek: dow };
}

/**
 * A library workout saved for the whole club (no pack on its row: a one-day session, a week kept as one list) holds
 * the three packs' paces on each step, and the watch text prints the first one alone. Each pack's own copy of it, the notes
 * that quote a pace included (as lib/day-session/watch.ts sends it); null when all three run the same.
 */
export function clubWorkoutCopies(workout: ParsedWorkout): Record<1 | 2 | 3, ParsedWorkout> | null {
  const g = splitIntoGroups({ workouts: [workout] });
  const copies = { 1: g.group1.workouts[0], 2: g.group2.workouts[0], 3: g.group3.workouts[0] };
  const [a, b, c] = [copies[1], copies[2], copies[3]].map((w) => JSON.stringify(w));
  return a === b && a === c ? null : copies;
}
