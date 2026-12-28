/**
 * Item 144: a club workout from the book, fitted to one academy trainee before it is put in their week. Switch
 * `book_club_to_trainee`, asked for the coach (POST /api/academy/day-plan/club-fit).
 *
 * No pace model of its own: the pack's paces become percents of the threshold they were written for (`fromClubPaces`), and those are
 * worked out from the trainee's own threshold and their pace update. The send of one day (api/academy/day-plan) does the same,
 * by the same functions in the same order. Whoever has nothing to go by gets a reason, never a pace.
 *
 * Pure. The route reads the facts; nothing is written, and the book's own workout is not touched.
 */
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { applyPaceAdjust, type PaceAdjust } from './coach-tools';
import { withPacedFor } from './paced-for';
import { resolveThreshold, withBandNote, type PaceBasis } from './day-send';
import type { Lane } from './group-lane';
import { hasAbsolutePaces, resolveLibraryWorkout, type LibraryStep } from './library';
import { fromClubPaces } from './senior-pick';

/** Why the workout stays closed. */
export type ClubFitReason = 'no-threshold' | 'pace-groups-unclear' | 'not-academy' | 'pace-left';

export interface ClubFitInput {
  workout: { name: string; notes: string | null; steps: WorkoutStep[] };
  lane: Lane;
  /** What this pack's paces were written for, sec/km. Null = the packs' goals don't say who is pack 1, 2 or 3. */
  referenceSec: number | null;
  /** The trainee, or null when there is no such one in the academy now. */
  trainee: { isAcademy: boolean; active: boolean; bandThresholdSec?: number | null } | null;
  threshold: { sec: number; source: 'test' | 'coach' } | null;
  adjust: PaceAdjust;
  dayOfWeek: number;
}

export type ClubFit =
  | { fits: false; reason: ClubFitReason }
  | {
    fits: true;
    lane: Lane;
    thresholdSec: number;
    paceBasis: PaceBasis;
    /** The workout as the academy's book holds one: percents of the threshold. This is what goes into the trainee's week, with the note that its paces are by the level. */
    workout: { name: string; notes: string | null; steps: LibraryStep[]; review: string[] };
    /** The same in the trainee's own paces, for the coach to see before it is added. */
    preview: ParsedWorkout;
  };

export function fitClubWorkout(input: ClubFitInput): ClubFit {
  const { trainee, workout, lane, referenceSec } = input;
  if (!trainee?.isAcademy || !trainee.active) return { fits: false, reason: 'not-academy' };
  if (!referenceSec) return { fits: false, reason: 'pace-groups-unclear' };
  const { sec, basis } = resolveThreshold(input.threshold?.sec, trainee.bandThresholdSec, input.threshold?.source);
  if (!sec || !basis) return { fits: false, reason: 'no-threshold' };

  const fitted = fromClubPaces(workout, lane, referenceSec);
  // One pack's number that stayed would reach the trainee as theirs.
  if (hasAbsolutePaces(fitted.steps)) return { fits: false, reason: 'pace-left' };
  const notes = basis === 'band' ? withBandNote(fitted.notes) : fitted.notes;
  const plain = resolveLibraryWorkout({ name: fitted.name, notes, steps: fitted.steps }, { thresholdPaceSec: sec, dayOfWeek: input.dayOfWeek });
  if (!plain) return { fits: false, reason: 'no-threshold' };
  return { fits: true, lane, thresholdSec: sec, paceBasis: basis, workout: { ...fitted, notes }, preview: applyPaceAdjust(withPacedFor(plain, sec), sec, input.adjust) };
}
