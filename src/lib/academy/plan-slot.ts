/**
 * A day in the composer's week, and what it becomes for ONE recipient.
 *
 * The composer pushes the same week to several trainees at once, and until the book existed
 * there was one way to make a trainee's copy: take the authored workout and shift every pace
 * by that trainee's band offset (`repaceWeek`). A book entry does not work that way. It stores
 * `92% מהסף` and nothing absolute, and the trainee's copy is derived from their OWN threshold
 * test — not from the author's paces, and not from anybody's offset.
 *
 * Mixing the two is where the bug would be. Resolve a book entry once, against the primary
 * trainee's threshold, drop the result into a slot, and the push loop then shifts those paces
 * again by each other recipient's offset: pace math applied twice, silently, and the second
 * trainee gets a session derived from the first trainee's test. `assertSlotsOnce` in the test
 * file is that exact scenario.
 *
 * So a slot remembers WHERE it came from, and materialisation happens per recipient:
 *
 *     written  →  repaced by that recipient's offset          (the existing mechanism)
 *     loaded   →  a day of somebody's saved week holds the paces they run: theirs stay as they are (`loadedOffset`)
 *     book     →  resolved from that recipient's own threshold (never repaced), then moved by their
 *                 own pace update and the paces set by hand, as the day flow does (day-plan)
 *
 * Neither path ever touches the other's input, which is the property worth having: it holds
 * no matter how the two pace mechanisms are reconciled later.
 */

import type { ParsedWorkout } from '@/lib/ai/types';

import { resolveLibraryWorkout, type LibraryEntry } from './library';
import { applyPaceAdjust } from './coach-tools';
import type { PaceAdjust } from './pace-kinds';
import { markOf, withPacedFor } from './paced-for';
import { repaceWeek } from './repace';
import { resolveThreshold, withBandNote } from './day-send';

/** What a slot has to keep of a book entry: enough to resolve it, and its id to mark used. */
export type SlotEntry = Pick<LibraryEntry, 'id' | 'name' | 'notes' | 'steps'>;

export interface LoadedFrom { athleteId: string; name: string; offsetSec: number | null }

export type PlanSlot =
  /** Written in the composer, or imported — it already holds absolute paces. */
  | { source: 'written'; workout: ParsedWorkout;
      /** The trainee whose saved week this day was loaded from, with their offset. Not there = it is nobody's: typed, imported or from the list. */
      of?: LoadedFrom }
  /** Picked from the book — it holds no paces at all until a recipient is named. */
  | { source: 'book'; entry: SlotEntry };

/** What the week needs to know about one trainee to make their copy of it. */
export interface Recipient {
  athleteId: string;
  /** The trainee's display name, so a refusal can say whose test is missing. */
  name: string;
  /** `effectiveOffsetSec(athlete.paceOffsetSec, band)`. Feeds WRITTEN slots only. */
  offsetSec: number | null;
  /** `thresholdPaceSec(latestUsable(tests))`. Feeds BOOK slots only. */
  thresholdPaceSec: number | null;
  /**
   * The band's own threshold (`bandThresholdSec`, day-send.ts): what a book slot is priced
   * from when there is no test, labelled as such. Null/absent = the band has no pace.
   */
  bandThresholdPaceSec?: number | null;
  /** Their pace update and the paces set by hand, in force that week (GET /api/academy/paces-in-force). Feeds BOOK slots only. */
  paceAdjust?: PaceAdjust | null;
}

/** A book slot that cannot be pushed to this recipient, and why. */
export interface SkippedSlot {
  dayOfWeek: number;
  entryId: string;
  name: string;
  /** 92% of nothing is not a pace — see `resolveLibraryWorkout`. */
  reason: 'no-test';
}

export interface MaterialisedWeek {
  athleteId: string;
  workouts: ParsedWorkout[];
  /** The offset moved the paces of at least one written day. */
  shifted: boolean;
  /** Whose saved week holds paces that can't be made this recipient's (`loadedOffset`). With it, nothing of this week may be saved or sent. */
  unclearFrom: string | null;
  /** Book days dropped for this recipient. The coach is shown these BEFORE the push. */
  skipped: SkippedSlot[];
  /**
   * Whether the watch should alarm on pace.
   *
   * Only when every workout in this push carries paces derived from this trainee's own
   * numbers. One written slot with no offset turns it off for the whole week, which is the
   * existing granularity — `paceAlerts` is a per-push flag, not a per-workout one — and the
   * safe direction: an alarm set to somebody else's pace is worse than no alarm.
   */
  paceAlerts: boolean;
}

/** The slots in day order, which is the order a week is read and pushed in. */
function inDayOrder(slots: Record<number, PlanSlot | undefined>): [number, PlanSlot][] {
  return Object.entries(slots)
    .filter((pair): pair is [string, PlanSlot] => pair[1] !== undefined)
    .map(([day, slot]): [number, PlanSlot] => [Number(day), slot])
    .sort((a, b) => a[0] - b[0]);
}

/** This day's paces may hold a trainee's own offset, so it is no workout for the shared list: picked from there, the offset is added again. */
export const mayHoldOffset = (slot: PlanSlot | undefined): boolean => slot?.source === 'written' && !!slot.of?.offsetSec && markOf(slot.workout.steps) !== null;

/**
 * How far a written day is moved for this recipient; 'unclear' = not known.
 *
 * A saved week is what its trainee sees and what their watch got, so for them it stays as it is: moved again at every load and send,
 * 5:00 with an offset of -10 became 4:50, 4:40, 4:30. Somebody with the same offset runs the same paces.
 * For another offset it matters whether the saved paces hold the first one's. The week doesn't say: this screen puts it in, the
 * day flow does not. With no offset there is nothing to hold, and they are moved as a typed day is.
 */
function loadedOffset(slot: Extract<PlanSlot, { source: 'written' }>, recipient: Recipient): number | null | 'unclear' {
  const from = slot.of;
  if (!from) return recipient.offsetSec;
  if (from.athleteId === recipient.athleteId || (from.offsetSec !== null && from.offsetSec === recipient.offsetSec)) return 0;
  return from.offsetSec && markOf(slot.workout.steps) ? 'unclear' : recipient.offsetSec;
}

/**
 * One week of slots → one week of real workouts for one recipient.
 *
 * `dayOfWeek` comes from the slot key rather than from the workout inside it, so moving a
 * workout between days cannot leave it claiming the day it was authored on.
 */
export function materialiseWeek(
  slots: Record<number, PlanSlot | undefined>,
  recipient: Recipient,
): MaterialisedWeek {
  const workouts: ParsedWorkout[] = [];
  const skipped: SkippedSlot[] = [];
  let everyPaceIsTheirs = true;
  let shifted = false;
  let unclearFrom: string | null = null;

  // The test, else the band's own pace — the one rule every academy path prices by.
  const priced = resolveThreshold(recipient.thresholdPaceSec, recipient.bandThresholdPaceSec);
  for (const [dayOfWeek, slot] of inDayOrder(slots)) {
    if (slot.source === 'book') {
      const resolved = resolveLibraryWorkout(
        priced.basis === 'band' ? { ...slot.entry, notes: withBandNote(slot.entry.notes) } : slot.entry,
        { thresholdPaceSec: priced.sec, dayOfWeek },
      );
      if (!resolved) {
        // Dropped, not degraded. The structure could be pushed with no targets, but that is
        // a third state — a session the coach believes has paces and does not — and the
        // academy's premise is that the pace comes from the test. The coach's move is to
        // send them to run one, so the refusal names them.
        skipped.push({ dayOfWeek, entryId: slot.entry.id, name: slot.entry.name, reason: 'no-test' });
        continue;
      }
      workouts.push(applyPaceAdjust(withPacedFor(resolved, priced.sec), priced.sec, recipient.paceAdjust ?? {}));
      // A band's pace is not this trainee's own: no pace alarm on it (the safe direction).
      if (priced.basis === 'band') everyPaceIsTheirs = false;
      continue;
    }

    // NOT resolved, NOT touched by the threshold: a written workout's paces are the author's,
    // and the offset is the only thing that makes them this trainee's.
    // What it says of its paces (the update they hold, the threshold they are from) is about whoever it was priced for. On anybody
    // else, their next update would move the paces by the wrong difference: there it is a pace written today (typed-paces.ts).
    const { paceAdjust: _update, pacedFor: _from, ...plain } = slot.workout;
    const written = slot.of?.athleteId === recipient.athleteId ? slot.workout : plain;
    const offset = loadedOffset(slot, recipient);
    if (offset === 'unclear') { unclearFrom = slot.of!.name; continue; }
    if (offset) shifted = true;
    const [repaced] = repaceWeek([{ ...written, dayOfWeek }], offset);
    workouts.push(repaced);
    if (recipient.offsetSec === null) everyPaceIsTheirs = false;
  }

  return {
    athleteId: recipient.athleteId,
    workouts,
    shifted,
    unclearFrom,
    skipped,
    paceAlerts: everyPaceIsTheirs && !unclearFrom && skipped.length === 0 && workouts.length > 0,
  };
}

/**
 * The book entries this week uses, for `PATCH /api/academy/library { action: 'used' }`.
 *
 * De-duplicated, because an entry pushed twice in one week is still one week of use — the
 * count answers "is this session part of how the academy trains", and a coach who puts the
 * same tempo on Tuesday and Thursday has not doubled that answer.
 */
export function bookEntryIds(slots: Record<number, PlanSlot | undefined>): string[] {
  const ids = new Set<string>();
  for (const [, slot] of inDayOrder(slots)) {
    if (slot.source === 'book') ids.add(slot.entry.id);
  }
  return [...ids];
}

/**
 * Whether a recipient can receive this week at all, and what is missing.
 *
 * The composer needs this BEFORE the push, on a list of trainees, to grey the ones it cannot
 * serve — which is why it does not just call `materialiseWeek` and look at `skipped`: a week
 * of nothing but book entries against a trainee with no test would push an empty plan.
 */
export function weekGaps(
  slots: Record<number, PlanSlot | undefined>,
  recipient: Recipient,
): { needsTest: boolean; needsBand: boolean; empty: boolean } {
  const entries = inDayOrder(slots);
  const hasBook = entries.some(([, s]) => s.source === 'book');
  const hasWritten = entries.some(([, s]) => s.source === 'written');
  const needsTest = hasBook && !resolveThreshold(recipient.thresholdPaceSec, recipient.bandThresholdPaceSec).sec;
  return {
    needsTest,
    // Not a blocker: a written week with no offset pushes the author's paces with the watch
    // alarms off, which is what it did before the book existed.
    needsBand: hasWritten && recipient.offsetSec === null,
    empty: entries.length === 0 || (needsTest && !hasWritten),
  };
}
