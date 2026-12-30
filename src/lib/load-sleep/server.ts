import type { createServerClient } from '@/lib/supabase/server';
import { isRunType } from '@/lib/activities/sport';
import { keptCopies } from '@/lib/academy/twins';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { activityLocalDateStr, addDaysToDateStr, israelToday } from '@/lib/utils';
import { DAYS_READ, NIGHTS_READ, buildOwnLoad, buildOwnNights, buildOwnSleep, type OwnLoad, type OwnNights, type OwnSleep, type SleepNight } from './model';

type Db = ReturnType<typeof createServerClient>;

interface Row {
  id: string; start_time: string; distance: number | null; duration: number | null; activity_type: string | null; source: string | null; garmin_activity_id: number | string | null;
}

/** A run whose only source is Strava. A row of before `source` has the Strava id there, below zero. */
export const stravaOnly = (r: Pick<Row, 'source' | 'garmin_activity_id'>) => r.source === 'strava' || (r.source == null && Number(r.garmin_activity_id) < 0);

/** One runner's own numbers (model.ts). The caller passes only the signed-in runner's id. Anything not read = it throws, never a zero. */
export async function loadOwnLoadSleep(db: Db, athleteId: string, now?: Date): Promise<{ load: OwnLoad; sleep: OwnSleep | null; nights: OwnNights }> {
  const today = israelToday(now);
  const [rows, nights] = await Promise.all([
    fetchAllRows<Row>((a, b) => db.from('athlete_activities')
      .select('id, start_time, distance, duration, activity_type, source, garmin_activity_id')
      .eq('athlete_id', athleteId)
      .gte('start_time', `${addDaysToDateStr(today, -DAYS_READ - 1)}T00:00:00Z`)
      .order('id').range(a, b)),
    nightsOf(db, athleteId, today),
  ]);
  // The copies first: a run that Garmin and Strava both have is Garmin's.
  const copies = keptCopies(rows);
  const runs = rows.filter((r) => !copies.has(r.id) && isRunType(r.activity_type) && Number(r.distance) > 0)
    .map((r) => ({ id: r.id, date: activityLocalDateStr(r.start_time), km: Number(r.distance) / 1000, strava: stravaOnly(r) }));
  return { load: buildOwnLoad(runs, today), sleep: buildOwnSleep(nights, today), nights: buildOwnNights(nights, today) };
}

/** 'YYYY-MM-DDTHH:MM:SS' (or with a space) → 'HH:MM'. */
export const clockOf = (v: unknown): string | null => {
  const m = typeof v === 'string' ? /[T ](\d{2}:\d{2})/.exec(v) : null;
  return m ? m[1] : null;
};

async function nightsOf(db: Db, athleteId: string, today: string): Promise<SleepNight[]> {
  const since = addDaysToDateStr(today, 1 - NIGHTS_READ);
  type R = { date: string; sleep_seconds: number | null; sleep_start_local?: string | null; sleep_end_local?: string | null };
  let res = await db.from('athlete_wellness').select('date, sleep_seconds, sleep_start_local, sleep_end_local')
    .eq('athlete_id', athleteId).gte('date', since).order('date', { ascending: true });
  // Migration 470 not pasted yet: the same read without the times.
  if (res.error && isMissingColumn(res.error)) {
    res = await db.from('athlete_wellness').select('date, sleep_seconds')
      .eq('athlete_id', athleteId).gte('date', since).order('date', { ascending: true }) as typeof res;
  }
  const { data, error } = res;
  if (error && isMissingTable(error)) return [];
  if (error) throw error;
  return ((data || []) as unknown as R[]).map((n) => ({
    date: n.date.slice(0, 10), seconds: Number(n.sleep_seconds) || 0,
    bedtime: clockOf(n.sleep_start_local), wake: clockOf(n.sleep_end_local),
  }));
}
