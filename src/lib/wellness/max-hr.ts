import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/** Days of the caller's own runs read for the highest heart rate they showed. */
export const MAX_HR_DAYS = 365;

export interface OwnMaxHr {
  /** The figure the athlete (or staff) set on the profile (athletes.max_hr_bpm, 120-230), else null. */
  profileBpm: number | null;
  /** The highest max_hr over their own activities of the last MAX_HR_DAYS, else null. */
  observedBpm: number | null;
}

const plausible = (n: unknown) => { const v = Number(n); return Number.isFinite(v) && v >= 120 && v <= 230 ? Math.round(v) : null; };

/** The caller's OWN max heart rate. Never throws: a failed read is a null, as `readWellnessNights` is an empty list. */
export async function readOwnMaxHr(db: SupabaseClient, athleteId: string, now?: Date): Promise<OwnMaxHr> {
  const since = `${addDaysToDateStr(israelToday(now), -MAX_HR_DAYS)}T00:00:00Z`;
  const [prof, obs] = await Promise.all([
    db.from('athletes').select('max_hr_bpm').eq('id', athleteId).maybeSingle(),
    db.from('athlete_activities').select('max_hr').eq('athlete_id', athleteId).gte('start_time', since)
      .not('max_hr', 'is', null).order('max_hr', { ascending: false }).limit(5),
  ]);
  const profileBpm = prof.error ? null : plausible((prof.data as { max_hr_bpm?: unknown } | null)?.max_hr_bpm);
  const observedBpm = obs.error ? null
    : ((obs.data || []) as Array<{ max_hr: unknown }>).map((r) => plausible(r.max_hr)).find((v) => v != null) ?? null;
  return { profileBpm, observedBpm };
}
