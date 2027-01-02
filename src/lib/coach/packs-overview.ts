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
import { fourthPaceFromNotes, lanePaceFromNotes, packTwins, splitIntoGroups, UNSURE } from '@/lib/ai/splitGroups';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { formatPaceRange, groupPaceTokens, joinGroupPaces, stepPaceTokens } from '@/lib/garmin/pace';
import { sameShape } from '@/lib/plans/carry-steps';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { listOfIndex, resolveGroup } from '@/lib/utils';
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

/**
 * What each pack runs, [pack 1, pack 2, pack 3]: its own pace in plain text, null = that pack has none there.
 * `paceText` can't say it: "3:50" is written both for a pace of all three and for one that only pack 1 has.
 */
export type PackPaces = [string | null, string | null, string | null];

/** `packPaces` is missing when a pack's own step (or session) can't be told: its list is built differently. */
export interface OverviewStep { name: string; paceText: string | null; packPaces?: PackPaces; fourthPace?: string }
export interface OverviewDay {
  dayOfWeek: number;
  date: string;
  name: string;
  workoutKey: string | null;
  /** Every pace of the session in club notation, one per paced step: "4:15 (4:25) ((4:35))". */
  paceText: string | null;
  /** Each pack's different paces of the session, in the steps' order: "4:40–5:15 · 3:50". */
  packPaces?: PackPaces;
  /** The fourth pack's, beside the three (an installed app reads exactly three): only when the coach wrote one, "4:40–5:15 · 4:00". */
  fourthPace?: string;
  steps: OverviewStep[];
}
export interface OverviewPack {
  id: string;
  name: string;
  /** 1–4 from resolveGroup(); 0 when the name maps to no pack. */
  index: number;
  displayName: string;
  hex: string;
  memberCount: number;
  /** This pack's own copy of the week (its own pace only). */
  days: Array<{ dayOfWeek: number; date: string; name: string; workoutKey: string | null; paceText: string | null; packPaces?: PackPaces }>;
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

/** The pack's number on the switcher, 0 when its name maps to no pack. The copy a send to it takes is `listOfPack` of it. */
export function packIndex(name: string | null | undefined): 0 | 1 | 2 | 3 | 4 {
  return (resolveGroup(name).index + 1) as 0 | 1 | 2 | 3 | 4;
}

/** Which of the week's three lists this pack number runs: the fourth pack runs pack 3's. */
export const listOfPack = (number: 1 | 2 | 3 | 4) => listOfIndex(number - 1) as 1 | 2 | 3;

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

/** One session's `packPaces`: the day's, and each flat step's. `fourth`: the fourth pack's own, where a pace of its own is written. */
export interface SessionPaces { day?: PackPaces; steps?: PackPaces[]; fourth?: { day: string; steps: Array<string | null> } }

/** What the fourth pack runs on a day: its own pace, else pack 3's. Undefined when its list's own can't be told. */
export const fourthDayPace = (p: SessionPaces): string | null | undefined => p.fourth?.day ?? p.day?.[2];

const PACKS = [1, 2, 3] as const;
type ByPack = Record<1 | 2 | 3, ParsedWorkout[]>;

const ONLY_A_PACE = /^\s*\d+:\d{2}(?:\s*[-–—]\s*\d+:\d{2})?\s*$/;
/** Faster than 2:30 a kilometre, a clock in a note is the time of the rep (as lib/plans/workout-line). */
const FASTEST_PACE_SEC = 150;

/** The pace in a pack's own copy of a step. One that says "pace" and has it only in its note is read there. */
function ownPace(s: WorkoutStep, printed: boolean): string | null {
  const min = s.targetPaceMinPerKm ?? s.targetPaceMaxPerKm;
  if (min) return s.targetType === 'no_target' && !printed ? null : formatPaceRange(min, s.targetPaceMaxPerKm);
  const noted = s.targetType === 'pace' && s.notes && ONLY_A_PACE.test(s.notes) ? lanePaceFromNotes(s.notes, 1) : null;
  return noted && noted.min >= FASTEST_PACE_SEC ? formatPaceRange(noted.min, noted.max) : null;
}

/**
 * `packPaces` for each session of `list` (one pack's, or the one list), from every pack's own copy of it. The same
 * session is found as the planner finds it (`packTwins`), never by its place in the week.
 */
function sessionPaces(list: ParsedWorkout[], copies: ByPack, oneList: boolean): SessionPaces[] {
  const twins = PACKS.map((n) => (oneList ? list.map((_, i) => i) : packTwins(list, copies[n])));
  return list.map((w, i) => {
    if (twins.some((t) => t[i] === UNSURE)) return {};
    const own = PACKS.map((n, p) => copies[n][twins[p][i]] as ParsedWorkout | undefined);
    const shown = flatSteps(w.steps || []);
    const paces = own.map((o, p) => flatSteps(o?.steps || []).map((s, k) => {
      // `groupPaces` is what paceText prints, whatever the step's type says.
      const pace = ownPace(s, !!(shown[k] as { groupPaces?: unknown } | undefined)?.groupPaces);
      if (pace || !oneList || p > 0) return pace;
      // "3:30 (3:40) ((3:50))" only in the note: the split gives packs 2 and 3 theirs as numbers, and pack 1 keeps the text.
      const noted = s.notes !== shown[k].notes ? lanePaceFromNotes(shown[k].notes, 1) : null;
      return noted ? formatPaceRange(noted.min, noted.max) : null;
    }));
    const noted = flatSteps(own[2]?.steps || []).map((s) => fourthPaceFromNotes(s.notes));
    const fourth = noted.some(Boolean) ? {
      day: [...new Set(noted.map((n, k) => (n ? formatPaceRange(n.min, n.max) : paces[2][k])).filter(Boolean))].join(' · '),
      steps: noted.map((n) => (n ? formatPaceRange(n.min, n.max) : null)),
    } : undefined;
    const day = paces.map((all) => [...new Set(all.filter(Boolean))].join(' · ') || null) as PackPaces;
    // A pack without the session has no pace in any of its steps; one with other steps can't be laid beside these.
    if (own.some((o) => o && !sameShape(w.steps || [], o.steps || []))) return { day, fourth: fourth && { day: fourth.day, steps: [] } };
    return { day, steps: shown.map((_, k) => paces.map((p) => p[k] ?? null) as PackPaces), fourth };
  });
}

/** `fourthPace` is in the answer only when one is written. */
export const fourthField = (pace: string | null | undefined): { fourthPace?: string } => (pace ? { fourthPace: pace } : {});

/** The stored plan as one copy per pack key, plus the club's view (every pack's pace on each step). */
export function overviewDays(stored: unknown, weekStart: string): { club: OverviewDay[]; byPack: ByPack; paces: Record<1 | 2 | 3, SessionPaces[]> } {
  if (!stored || typeof stored !== 'object') return { club: [], byPack: { 1: [], 2: [], 3: [] }, paces: { 1: [], 2: [], 3: [] } };
  let byPack: ByPack;
  let base: ParsedWorkout[];
  let copies: ByPack;
  const oneList = !('group1' in stored);
  const split = (workouts: ParsedWorkout[]): ByPack => {
    const g = splitIntoGroups({ workouts });
    return { 1: g.group1.workouts, 2: g.group2.workouts, 3: g.group3.workouts };
  };
  if (!oneList) {
    const g = normalizeParsedWorkouts(stored as never) as Record<string, { workouts?: ParsedWorkout[] }>;
    byPack = { 1: g.group1?.workouts ?? [], 2: g.group2?.workouts ?? [], 3: g.group3?.workouts ?? [] };
    base = withGroupPaces(byPack[1], stored);
    // A pack with no list of its own runs the first one that is stored (lib/plans/pack-copies); an empty list is an unwritten week.
    const first = split(PACKS.map((n) => g[`group${n}`]?.workouts).find(Array.isArray) ?? []);
    const of = (n: 1 | 2 | 3) => g[`group${n}`]?.workouts ?? first[n];
    copies = { 1: of(1), 2: of(2), 3: of(3) };
  } else {
    const flat = ((stored as { workouts?: ParsedWorkout[] }).workouts ?? []) as ParsedWorkout[];
    byPack = { 1: flat, 2: flat, 3: flat };
    base = flat;
    copies = split(flat);
  }
  const clubPaces = sessionPaces(base, copies, oneList);
  const club = base
    .map((w, i) => ({ w, paces: clubPaces[i] }))
    .filter(({ w }) => Number.isInteger(w.dayOfWeek))
    .map(({ w, paces }) => ({
      dayOfWeek: w.dayOfWeek,
      date: planDayKey(weekStart, w.dayOfWeek),
      name: w.name ?? '',
      workoutKey: w.workoutKey ?? null,
      paceText: sessionPaceText(w),
      packPaces: paces.day,
      ...fourthField(paces.fourth?.day),
      steps: flatSteps(w.steps || []).map((s, k) => ({ name: stepName(s), paceText: stepPaceText(s), packPaces: paces.steps?.[k], ...fourthField(paces.fourth?.steps[k]) })),
    }))
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek);
  const of = (n: 1 | 2 | 3) => (oneList ? clubPaces : sessionPaces(byPack[n], copies, false));
  return { club, byPack, paces: { 1: of(1), 2: of(2), 3: of(3) } };
}

export function buildOverview(input: {
  weekStart: string;
  plan: { id: string; parsed_workouts: unknown } | null;
  groups: Array<{ id: string; name: string | null }>;
  memberCounts: Map<string, number>;
  /** How many a send goes to, when that is not the same number (packs/counted.ts). */
  sendCounts?: Map<string, number>;
}): PacksOverview {
  const { club, byPack, paces } = overviewDays(input.plan?.parsed_workouts ?? null, input.weekStart);
  const packs = input.groups.map((g): OverviewPack => {
    const r = resolveGroup(g.name);
    const index = packIndex(g.name);
    const list = index ? listOfPack(index) : null;
    const own = list ? byPack[list] : [];
    return {
      id: g.id,
      name: g.name ?? '',
      index,
      displayName: r.displayName,
      hex: r.hex,
      memberCount: input.memberCounts.get(g.id) ?? 0,
      days: own
        .map((w, i) => ({ w, // `packPaces` is packs 1 to 3; the fourth pack's day says its pace in `paceText` alone.
          packPaces: list && index < 4 ? paces[list][i].day : undefined,
          fourth: index === 4 ? fourthDayPace(paces[3][i]) : undefined }))
        .filter(({ w }) => Number.isInteger(w.dayOfWeek))
        .map(({ w, packPaces, fourth }) => ({ dayOfWeek: w.dayOfWeek, date: planDayKey(input.weekStart, w.dayOfWeek), name: w.name ?? '', workoutKey: w.workoutKey ?? null, paceText: fourth === undefined ? sessionPaceText(w) : fourth, packPaces }))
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
