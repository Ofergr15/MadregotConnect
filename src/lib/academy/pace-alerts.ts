/**
 * "Beep on pace": whether an academy trainee's watch gets pace-zone ALARMS (Garmin
 * `pace.zone`, Apple range alerts) or the pace as info-only text.
 *
 * The TRAINEE decides (owner, 2026-12-22 07:50): "whoever trains in the academy decides
 * whether he wants the watch to beep or not". Stored per athlete in
 * `athletes.pace_alerts_pref` (migration 457): true = beep, false = never beep,
 * null = not answered yet, which keeps the behaviour from before the question existed
 * (the academy-wide `settings.paceAlerts`).
 *
 * ONE decision for every push path (push-workouts, academy dispatch/resend, day-plan,
 * coach-tools-server writeWeek, plan-builder pushToAthletes, the own-day resend), so the
 * watch cannot beep on one path and stay silent on another for the same answer.
 *
 * Club (non-academy) athletes never get alarms, whatever is stored. The existing safety
 * vetoes (a club week, paces not priced from the trainee's own numbers, the planner's
 * per-push veto) still win over a "yes": an alarm set to somebody else's pace is worse
 * than no alarm, and a "yes" is consent to beeping, not to beeping at a wrong number.
 */

import type { createServerClient } from '@/lib/supabase/server';

export type PaceAlertsPref = boolean | null;

export interface PaceTargetInput {
  isAcademy: boolean | null | undefined;
  /** The trainee's own answer. null/undefined = not answered (or the column is missing). */
  pref: PaceAlertsPref | undefined;
  /** The academy-wide setting (`AcademySettings.paceAlerts`): the default for an unanswered trainee. */
  academyPaceAlerts: boolean;
  /** A path's own safety veto (club week, unpriced paces, the caller's veto). True = no alarms. */
  veto?: boolean;
}

export function decidePaceTarget({ isAcademy, pref, academyPaceAlerts, veto = false }: PaceTargetInput): boolean {
  if (!isAcademy) return false;
  if (veto) return false;
  if (pref === false) return false;
  if (pref === true) return true;
  return !!academyPaceAlerts;
}

/** A stored value as the API returns it: only a real boolean counts, anything else is "not answered". */
export function normalizePref(value: unknown): PaceAlertsPref {
  return typeof value === 'boolean' ? value : null;
}

type Db = ReturnType<typeof createServerClient>;

/**
 * The stored answers for these athletes. Never throws: before migration 457 (no column),
 * on any read error, or for an athlete not found, the answer is null — today's behaviour.
 */
export async function loadPaceAlertsPrefs(supabase: Db, athleteIds: string[]): Promise<Map<string, PaceAlertsPref>> {
  const out = new Map<string, PaceAlertsPref>();
  const ids = [...new Set(athleteIds.filter(Boolean))];
  if (!ids.length) return out;
  try {
    const res = await supabase.from('athletes').select('id, pace_alerts_pref' as 'id').in('id', ids);
    if (!res || res.error || !Array.isArray(res.data)) return out;
    for (const row of res.data as unknown as Array<{ id?: unknown; pace_alerts_pref?: unknown }>) {
      if (typeof row?.id === 'string') out.set(row.id, normalizePref(row.pace_alerts_pref));
    }
  } catch {
    // column missing / mocked client: unanswered for all
  }
  return out;
}

/** One athlete's stored answer; `{ missing: true }` when the column does not exist yet. */
export async function loadPaceAlertsPref(supabase: Db, athleteId: string): Promise<{ pref: PaceAlertsPref; missing: boolean }> {
  try {
    const res = await supabase.from('athletes').select('id, pace_alerts_pref' as 'id').eq('id', athleteId).maybeSingle();
    if (!res || res.error) return { pref: null, missing: true };
    return { pref: normalizePref((res.data as { pace_alerts_pref?: unknown } | null)?.pace_alerts_pref), missing: false };
  } catch {
    return { pref: null, missing: true };
  }
}
