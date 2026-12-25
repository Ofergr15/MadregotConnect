import type { ParsedWorkout } from '@/lib/ai/types';
import { readClubEnablementRows } from '@/lib/features/server';
import type { createServerClient } from '@/lib/supabase/server';
import { readSetting } from '@/lib/week-setup/server';
import { withPresetMarks } from './preset-marks';

/**
 * A new week the server reads by itself starts with the marks the plan entry would give it. Only with
 * `important_workout_mark` on for the whole club; anything not read = the week as it is, the import never fails on it.
 */
export async function presetNewWeek<T>(db: ReturnType<typeof createServerClient>, week: T): Promise<T> {
  const list = (week as { workouts?: ParsedWorkout[] } | null)?.workouts;
  if (!Array.isArray(list)) return week;
  try {
    const { rows, failed } = await readClubEnablementRows(['important_workout_mark'], db);
    if (failed || !rows?.some((r) => r.enabled)) return week;
    const { teamDays } = await readSetting<{ teamDays?: number[] }>(db, 'reminder_config', {});
    return { ...week, workouts: withPresetMarks(list, teamDays ?? [2, 5]) };
  } catch { return week; }
}
