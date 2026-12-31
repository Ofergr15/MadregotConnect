/**
 * "אימון קבוצתי" on a level's workouts (Ofer, 31.12): the same mark as "אימון חשוב" (`important`, lib/plans/marked-workout.ts).
 * It starts on for what is run together on the club's group days and off for all the rest, and the coach changes it before the publish.
 * Every workout of a draft carries it, so an app knows by it that the server takes the switch.
 */
import type { ParsedWorkout } from '@/lib/ai/types';
import { errorCode } from '@/lib/errors/swallowed';
import { markChosen } from '@/lib/plans/marked-workout';
import { isTogether } from '@/lib/plans/preset-marks';
import { readSetting } from '@/lib/week-setup/server';
import type { Db } from './draft';

const DAYS = [2, 5];

/** The club's group days. Not read = the usual ones: it is only where the switches start, and the coach sees them. */
export async function groupDays(db: Db): Promise<number[]> {
  try { return (await readSetting<{ teamDays?: number[] }>(db, 'reminder_config', {})).teamDays ?? DAYS; } catch (e) {
    console.error('[academy/programme] the group days were not read:', errorCode(e));
    return DAYS;
  }
}

/** What the coach chose stays. */
export const withGroupMarks = (workouts: ParsedWorkout[], days: number[] = DAYS): ParsedWorkout[] =>
  workouts.map((w, i) => (markChosen(w) ? w : { ...w, important: isTogether(workouts, i, days) }));

const at = (w: ParsedWorkout, day: unknown, part: unknown) => w.dayOfWeek === day && (w.partIndex ?? 1) === part;

/** One switch. null = there is no such workout. */
export function marked(workouts: ParsedWorkout[], day: unknown, part: unknown, on: boolean): ParsedWorkout[] | null {
  return workouts.some((w) => at(w, day, part)) ? workouts.map((w) => (at(w, day, part) ? { ...w, important: on } : w)) : null;
}
