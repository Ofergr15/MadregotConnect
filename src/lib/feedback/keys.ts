/**
 * The keys a run's "איך הרגשת?" can be stored under: its garmin_activity_id, and — for a
 * Strava run later upgraded in place to its Garmin twin — the `-strava_activity_id` it was
 * answered under before the upgrade (U12), so the answer is not orphaned.
 */
export function feedbackKeysOf(act: { garmin_activity_id?: unknown; strava_activity_id?: unknown }): number[] {
  const out: number[] = [];
  if (act.garmin_activity_id != null && Number.isFinite(Number(act.garmin_activity_id))) out.push(Number(act.garmin_activity_id));
  const s = Number(act.strava_activity_id);
  if (act.strava_activity_id != null && Number.isFinite(s) && s > 0 && !out.includes(-s)) out.push(-s);
  return out;
}
