/**
 * S5 (14.12, owner rule "no maps / no location for youth"; flag `youth_no_weather_point`, club scope, default off):
 * a U21 youth's run start point never goes to a third party. Today the one such call is the run-analysis
 * conditions card (Open-Meteo, `GET /api/activities/analysis`). Fails closed: a failed youth read, or a flag read
 * that cannot answer, withholds.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { youthAthleteIds } from './world';
import { youthGuardOn } from './flag-guard';

export async function youthWeatherPointWithheld(db: SupabaseClient, ownerId: string | null | undefined): Promise<boolean> {
  if (!(await youthGuardOn(db, 'youth_no_weather_point'))) return false;
  const youth = await youthAthleteIds(db);
  if (youth.failed) return true;
  return !!ownerId && youth.ids.has(ownerId);
}
