/**
 * Who gets a day's workout, and what their week becomes — the pure half of "לשלוח".
 *
 * The send screen offers the same session to the coach's other trainees, "each at their
 * own pace". Three rules decide who actually receives it, and they are the mockup's own:
 *
 *   - no usable test → priced from their BAND's own threshold
 *     (`academy_bands.pace_profile.thresholdPaceSec`), and the session says so ("קצב לפי
 *     הרמה — עוד אין טסט") on the watch and in the app. Only a pace the band actually
 *     has: a band without one is not guessed from a club lane (2026-10-19 — the bands'
 *     paces have never been set, and a lane is a different squad). No test and no band
 *     pace → not sent (`no-test`, "אין קצבים לרמה — צריך טסט או קצבי רמה").
 *   - already has a workout that day → skipped. Sending would silently replace a session
 *     their coach wrote for them. The PRIMARY trainee is the exception: replacing their
 *     day is what the coach opened this screen to do.
 *   - not an active academy trainee → skipped.
 *
 * Pure. The route reads the facts, this decides, the route writes.
 */

import type { ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

export interface SendCandidate {
  id: string;
  isPrimary: boolean;
  thresholdSec: number | null;
  /** Where `thresholdSec` came from: an approved test or the coach's baseline. */
  thresholdSource?: 'test' | 'coach' | null;
  /** The band's reference threshold (sec/km) used when there is no test; null = no band. */
  fallbackThresholdSec?: number | null;
  hasWorkoutThatDay: boolean;
  isAcademy: boolean;
  active: boolean;
}

export type SkipReason = 'no-test' | 'has-workout' | 'not-academy';

/** Where a trainee's paces come from: their own test, or their band while they have none. */
/** 'coach' = the coach's pace baseline (coach-baseline.ts), priced like a test, said differently. */
export type PaceBasis = 'test' | 'band' | 'coach';

/** The line a band-priced session carries, on the watch and in the app. */
export const BAND_PACE_NOTE = 'קצב לפי הרמה — עוד אין טסט';
/** The same line as it was written until 2026-12-26: sessions saved before then still carry it. */
export const OLD_BAND_PACE_NOTE = 'קצב לפי הדבוקה — עוד אין טסט';

export type SendDecision =
  | { id: string; action: 'send'; thresholdSec: number; basis: PaceBasis }
  | { id: string; action: 'skip'; reason: SkipReason };

/**
 * The candidates of a send, from what was read about them. The send (api/academy/day-plan) and its preview
 * (lib/coach/send-preview) both build them here. `primaryId`: whose day the coach opened; null = nobody's.
 */
export function sendCandidates(input: {
  ids: string[];
  primaryId: string | null;
  trainees: ReadonlyMap<string, { isAcademy: boolean; active: boolean; bandThresholdSec: number | null }>;
  thresholds: Record<string, { sec: number; source: 'test' | 'coach' } | null>;
  weeks: Record<string, { workouts: ParsedWorkout[] }>;
  dayOfWeek: number;
}): SendCandidate[] {
  return input.ids.map((id) => ({
    id,
    isPrimary: id === input.primaryId,
    thresholdSec: input.thresholds[id]?.sec ?? null,
    thresholdSource: input.thresholds[id]?.source ?? null,
    fallbackThresholdSec: input.trainees.get(id)?.bandThresholdSec ?? null,
    hasWorkoutThatDay: hasWorkoutOn(input.weeks[id]?.workouts ?? [], input.dayOfWeek),
    isAcademy: !!input.trainees.get(id)?.isAcademy,
    active: !!input.trainees.get(id)?.active,
  }));
}

/** The threshold to price with, and where it came from; `sec: null` = nothing to price with. */
export function resolveThreshold(
  testSec: number | null | undefined,
  fallbackSec: number | null | undefined,
  testSource?: 'test' | 'coach' | null,
): { sec: number | null; basis: PaceBasis | null } {
  if (testSec && testSec > 0) return { sec: testSec, basis: testSource === 'coach' ? 'coach' : 'test' };
  if (fallbackSec && fallbackSec > 0) return { sec: fallbackSec, basis: 'band' };
  return { sec: null, basis: null };
}

export function decideRecipients(candidates: SendCandidate[]): SendDecision[] {
  return candidates.map((c): SendDecision => {
    if (!c.isAcademy || !c.active) return { id: c.id, action: 'skip', reason: 'not-academy' };
    const { sec, basis } = resolveThreshold(c.thresholdSec, c.fallbackThresholdSec, c.thresholdSource);
    if (!sec || !basis) return { id: c.id, action: 'skip', reason: 'no-test' };
    if (c.hasWorkoutThatDay && !c.isPrimary) return { id: c.id, action: 'skip', reason: 'has-workout' };
    return { id: c.id, action: 'send', thresholdSec: sec, basis };
  });
}

/**
 * The band's own threshold pace (sec/km), or null when the band has none — the ONE place
 * every academy pricing path (day-plan, copy-week, missed-week, the composer's book slots)
 * reads the fallback from, so they cannot drift apart.
 */
export function bandThresholdSec(profile: { thresholdPaceSec?: number | null } | null | undefined): number | null {
  const sec = profile?.thresholdPaceSec;
  return typeof sec === 'number' && sec > 0 ? Math.round(sec) : null;
}

/**
 * A week's workouts as priced for one trainee: band-priced ones (basis 'band') carry the
 * band line, test-priced and unpriced ones are returned as they are. `paced` per workout
 * says which ones actually got paces (a copy with no threshold has none to label).
 */
export function markBandPriced<W extends { description?: string }>(
  workouts: Array<{ workout: W; paced: boolean }>,
  basis: PaceBasis | null,
): W[] {
  return workouts.map(({ workout, paced }) => (basis === 'band' && paced ? withBandDescription(workout) : workout));
}

/** A workout priced from the band: the band line goes first in its description. */
export function withBandDescription<W extends { description?: string }>(workout: W): W {
  return { ...workout, description: withBandNote(workout.description) };
}

/** A band-priced session's notes: the band line first, then whatever the coach wrote. */
/** The coach's own note, without the band line a send added (for editing it again). */
export function withoutBandNote(notes: string | null | undefined): string | null {
  const rest = (notes || '').trim();
  const line = [BAND_PACE_NOTE, OLD_BAND_PACE_NOTE].find((l) => rest.startsWith(l));
  return (line ? rest.slice(line.length).trim() : rest) || null;
}

export function withBandNote(notes: string | null | undefined): string {
  const rest = withoutBandNote(notes);
  return rest ? `${BAND_PACE_NOTE}\n${rest}` : BAND_PACE_NOTE;
}

/** True when a week already holds a session on this day. */
export function hasWorkoutOn(workouts: ParsedWorkout[], dayOfWeek: number): boolean {
  return workouts.some(w => w?.dayOfWeek === dayOfWeek && Array.isArray(w.steps) && w.steps.length > 0);
}

/**
 * The week with `next` on its day. Every part already on that day goes — a day replaced is
 * replaced whole, or a two-part day would keep its evening run beside the new session —
 * and the rest of the week is kept exactly as it was, in day order.
 */
export function mergeDay(workouts: ParsedWorkout[], next: ParsedWorkout): ParsedWorkout[] {
  const kept = workouts.filter(w => w?.dayOfWeek !== next.dayOfWeek);
  // The part fields of whatever was there before describe a day that no longer exists.
  return [...kept, withoutPart(next)].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
}

function withoutPart(workout: ParsedWorkout): ParsedWorkout {
  const { partIndex: _i, dayPlace: _p, partCount: _c, partKind: _k, workoutKey: _key, ...clean } = workout;
  void _i; void _p; void _c; void _k; void _key;
  return clean;
}

/** The most workouts one day may have, as in the app's week editor. */
export const MOST_ON_A_DAY = 2;

/** How many workouts a day has. Rest is none. */
export const countOn = (workouts: ParsedWorkout[], dayOfWeek: number): number => workouts.filter((w) => hasWorkoutOn([w], dayOfWeek)).length;

/**
 * The week with `next` beside what its day has, and after it. What is there keeps its place and its kind, and so its key: a
 * run of it, and its row on the watch, are still of it. A rest row makes room. `recorded`: the highest place that was already
 * used on that day (lib/watch/ran `lastPartOnRecord`), so a new workout never takes the key of one that is no longer in the plan.
 */
export function addToDay(workouts: ParsedWorkout[], next: ParsedWorkout, recorded = 0): ParsedWorkout[] {
  const week = normalizeParsedWorkouts({ workouts: workouts.filter((w) => w?.dayOfWeek !== next.dayOfWeek || hasWorkoutOn([w], next.dayOfWeek)) }).workouts;
  const last = Math.max(recorded, ...week.filter((w) => w.dayOfWeek === next.dayOfWeek).map((w) => w.partIndex ?? 0));
  return [...week, { ...withoutPart(next), ...(last ? { partIndex: last + 1 } : {}) }].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
}
