import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { readClubEnablementRows } from '@/lib/features/server';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { markedDaysOf } from './plan-days';

/**
 * `important_workout_mark`: with it on for the whole club, a week with marks has ONE source for its quality days, the marks
 * (07:30 push, photo folder, feed row, names of runs, club numbers): not the days picked on the old card, and not what the
 * plan looks like. Undefined = not decided here: the switch is off, or the week has no marks. The switch is read only for a
 * week with marks, so without them nothing costs more or can newly fail. Not read = the days as they
 * were before the marks, logged: the switch may well be off, and the morning's push must not stop for it.
 */
export async function daysByMark(db: ReturnType<typeof createServerClient>, lists: ParsedWorkout[][]): Promise<number[] | undefined> {
  const days = markedDaysOf(lists);
  if (!days) return undefined;
  const { rows, failed } = await readClubEnablementRows(['important_workout_mark'], db);
  if (failed) { noteSwallowed('quality-session.marked-days', new Error('important_workout_mark was not read')); return undefined; }
  return rows?.some((r) => r.enabled) ? days : undefined;
}
