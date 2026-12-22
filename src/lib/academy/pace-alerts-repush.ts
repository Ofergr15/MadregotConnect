import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf, shiftWeekStart } from '@/lib/utils';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { pushWeekToAthlete, type PushTargetAthlete } from '@/lib/garmin/push-week';
import { loadAcademySettings } from './settings-server';
import { decidePaceTarget, type PaceAlertsPref } from './pace-alerts';
import type { ParsedWorkout } from '@/lib/ai/types';

type Db = ReturnType<typeof createServerClient>;

/**
 * After a trainee changes "beep on pace": their UPCOMING workouts go to the watch again with
 * the new configuration — this plan week and the next, today and later only. A past day is
 * never re-sent (its run is done; replacing the workout would only orphan the activity link).
 *
 * The same delivery and the same rules as POST /api/academy/dispatch/resend ("לשלוח שוב"):
 * the trainee's own newest `weekly_plans` row per week, `pushWeekToAthlete` (which replaces
 * what this plan put on each date), and the same "priced" veto (no band and no personal offset
 * = the paces are not theirs = no alarm, whatever they answered). A trainee following the club
 * week has no row of their own: the club week never carries alarms, so nothing changes there.
 *
 * Returns how many workouts were re-sent. Never throws: a failed re-push leaves the old
 * workouts on the watch, and the answer is stored either way.
 */
export async function repushUpcomingWithPref(supabase: Db, athleteId: string, pref: PaceAlertsPref): Promise<number> {
  try {
    const { data: athlete } = await supabase
      .from('athletes')
      .select('id, name, garmin_auth, is_academy, academy_band_id, academy_pace_offset_sec, group_id, groups!group_id(pace_profile)')
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    const a = athlete as {
      id: string; name: string; garmin_auth?: unknown; is_academy?: boolean | null;
      academy_band_id?: string | null; academy_pace_offset_sec?: number | null;
    } | null;
    if (!a?.garmin_auth || !a.is_academy) return 0;

    const { paceAlerts } = await loadAcademySettings();
    const priced = (a.academy_band_id ?? null) !== null || typeof a.academy_pace_offset_sec === 'number';
    const paceTarget = decidePaceTarget({ isAcademy: a.is_academy, pref, academyPaceAlerts: paceAlerts, veto: !priced });

    const today = israelToday();
    const thisWeek = planWeekStartOf(today);
    let sent = 0;
    for (const weekStart of [thisWeek, shiftWeekStart(thisWeek, 1)]) {
      const { data: plan } = await supabase
        .from('weekly_plans')
        .select('id, parsed_workouts, created_at')
        .eq('coach_id', COACH_ID)
        .eq('athlete_id', athleteId)
        .eq('week_start_date', weekStart)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const saved = (plan?.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts;
      if (!plan || !Array.isArray(saved) || !saved.length) continue;
      const upcoming = upcomingOnly(normalizeWorkoutParts({ workouts: saved }).workouts as ParsedWorkout[], weekStart, today);
      if (!upcoming.length) continue;
      const result = await pushWeekToAthlete({
        supabase,
        athlete: a as PushTargetAthlete,
        plannedWorkouts: upcoming,
        weekStartDate: weekStart,
        planId: (plan as { id: string }).id,
        paceTarget,
        notify: false, // they just pressed the switch
        cleanDayOnce: true,
      });
      if (result.status === 'success') sent += upcoming.length;
    }
    return sent;
  } catch {
    return 0;
  }
}

/** Today and later: a plan day is a dayOfWeek, so it is turned into a date and compared as one. */
export function upcomingOnly(workouts: ParsedWorkout[], weekStart: string, today: string): ParsedWorkout[] {
  return workouts.filter((w) => typeof w.dayOfWeek === 'number' && planDayKey(weekStart, w.dayOfWeek) >= today);
}
