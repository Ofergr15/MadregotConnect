import type { SupabaseClient } from '@supabase/supabase-js';
import { garminBrakeRemaining } from '@/lib/garmin/auth-guard';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { GarminClient } from '@/lib/garmin/client';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { statusFromError } from '@/lib/outbound/gateway';
import { looksLikeAuthFailure, markProviderNeedsReauth } from '@/lib/providers/health';
import { israelToday } from '@/lib/utils';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { daysBefore, missingNights, upsertWellnessRows } from '@/lib/wellness/sweep';
import { youthAthleteIds } from '@/lib/youth/world';

/**
 * Last night, for a member who is west of Israel, on the day it ended.
 *
 * Garmin files a night under the watch's own date, and the sweep asks by that date, so the label is right abroad too. What is late is
 * the reading: the sweep runs once, at 05:40 UTC, when it is 00:40 in New York and that date's night has not been slept. It was read
 * the next morning. This second look, later in the same Israeli day, asks for that one date. East of Israel 05:40 UTC is already
 * after the morning, so there is nothing to add there.
 *
 * Who: the last activity with a start point in the past WEST_DAYS began west of WEST_OF_LNG. No time zone is stored. No start point
 * (a treadmill) = not asked, as before. The place is used here only and is never logged or returned.
 *
 * Under 21: left out by the list itself, not by the missing start point (`youth_no_gps_store` is off by default, so theirs may be kept).
 * The list not read = nobody is asked. That list may be an older one kept over a failed read, so each person is also read right before
 * Garmin is asked, by the mark and by the birth date (`isUnder21`), and not read = not asked. No birth date and no mark = asked, as
 * `isUnder21` has it everywhere.
 *
 * Cost: at most ONE Garmin read a person a day, and none when the date already has its night. A night found here is not asked for by
 * the next morning's sweep. A night still empty writes nothing: that sweep asks for it as it always did.
 */
export const WEST_OF_LNG = 22;
export const WEST_DAYS = 14;

/** The mark or the birth date, read now. No row, or not read, counts as under 21. */
async function under21Now(supabase: SupabaseClient, id: string, today: string): Promise<boolean> {
  try {
    const read = (cols: string) => supabase.from('athletes').select(cols).eq('id', id).maybeSingle();
    let r = await read('birth_date, is_youth');
    if (r.error && isMissingColumn(r.error, 'is_youth')) r = await read('birth_date'); // before 414: no youth
    return !!r.error || !r.data || isUnder21(r.data as unknown as Parameters<typeof isUnder21>[0], today);
  } catch {
    return true;
  }
}

export async function readWestNights(
  supabase: SupabaseClient,
  today = israelToday(),
  opts: { outOfTime?: () => boolean } = {},
) {
  const result = { west: 0, asked: 0, stored: 0, failed: 0, stopped: null as 'time' | 'rate_limit' | 'list_unread' | null };
  const youth = await youthAthleteIds(supabase);
  if (youth.failed) { result.stopped = 'list_unread'; return result; }
  const since = `${daysBefore(today, WEST_DAYS)}T00:00:00Z`;
  const { data: began, error } = await supabase
    .from('athlete_activities').select('athlete_id')
    .gte('start_time', since).lt('start_lng', WEST_OF_LNG)
    .order('start_time', { ascending: false }).limit(1000);
  if (error) throw error;
  const ids = [...new Set((began || []).map((r: { athlete_id: string }) => r.athlete_id))].filter((id) => !youth.ids.has(id));
  if (!ids.length) return result;

  const { data: athletes, error: athletesError } = await supabase
    .from('athletes').select('id, garmin_auth').in('id', ids).eq('status', 'active').not('garmin_auth', 'is', null);
  if (athletesError) throw athletesError;

  for (const athlete of (athletes || []) as Array<{ id: string; garmin_auth: unknown }>) {
    if (opts.outOfTime?.()) { result.stopped = 'time'; break; }
    if (garminBrakeRemaining() > 0) { result.stopped = 'rate_limit'; break; }
    try {
      const { data: last, error: lastError } = await supabase
        .from('athlete_activities').select('start_lng')
        .eq('athlete_id', athlete.id).gte('start_time', since).not('start_lng', 'is', null)
        .order('start_time', { ascending: false }).limit(1);
      if (lastError) throw lastError;
      const lng = (last as Array<{ start_lng: number | string }> | null)?.[0]?.start_lng;
      if (lng == null || Number(lng) >= WEST_OF_LNG) continue; // home again
      result.west += 1;

      const { data: have, error: haveError } = await supabase
        .from('athlete_wellness').select('date, sleep_seconds, resting_hr, fetched_at')
        .eq('athlete_id', athlete.id).gte('date', daysBefore(today, 30));
      if (haveError) throw haveError;
      if (!missingNights(today, have || [], 1).length) continue;
      if (await under21Now(supabase, athlete.id, today)) continue;

      const client = new GarminClient(athlete.garmin_auth as ConstructorParameters<typeof GarminClient>[0]);
      result.asked += 1;
      let night;
      try {
        night = await client.getWellness(today);
      } catch (e) {
        result.failed += 1;
        if (statusFromError(e) === 429) { result.stopped = 'rate_limit'; break; }
        if (looksLikeAuthFailure(e)) await markProviderNeedsReauth(supabase, athlete.id, 'garmin');
        continue;
      } finally {
        await persistRefreshedGarminTokens(supabase, athlete.id, client);
      }
      if (night.sleepSeconds == null && night.restingHr == null) continue;
      const { error: writeError } = await upsertWellnessRows(supabase, [{
        athlete_id: athlete.id, date: today,
        sleep_seconds: night.sleepSeconds, resting_hr: night.restingHr, sleep_score: night.sleepScore ?? null,
        fetched_at: new Date().toISOString(),
      }]);
      if (writeError) throw writeError;
      result.stored += 1;
    } catch {
      result.failed += 1; // one person's trouble is not the next one's
    }
  }
  return result;
}
