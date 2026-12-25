import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr } from '@/lib/utils';
import type { loadAthleteFeeds } from './data-feed-server';

/** The same client as the feed reads next door (a type only, nothing is imported at run time). */
type Db = Parameters<typeof loadAthleteFeeds>[0];

/** A run stored in the last 14 days (today is one of them), by hand too: their data does arrive, so they are graded. */
export const LOGS_WITHIN_DAYS = 14;
/** `feedLostOn` (board.ts) of somebody whose data never came: before every plan. */
export const NEVER_CAME = '0001-01-01';
const CHUNK = 200;

/**
 * Who has neither Garmin nor Strava connected and no run stored lately: a planned day without a run says nothing about
 * them, so it is not "לא בוצע". A read that failed is not "nothing connected": then it is nobody, and all are graded as before.
 */
export async function loadNoDataIds(db: Db, athleteIds: string[], today: string): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    for (let i = 0; i < athleteIds.length; i += CHUNK) {
      const { data, error } = await db.from('athletes').select('id, has_garmin, has_strava').in('id', athleteIds.slice(i, i + CHUNK));
      if (error) throw error;
      const bare = ((data ?? []) as Array<{ id: string; has_garmin: unknown; has_strava: unknown }>)
        .filter((r) => r.has_garmin === false && r.has_strava === false).map((r) => r.id);
      if (!bare.length) continue;
      const since = addDaysToDateStr(today, -(LOGS_WITHIN_DAYS - 1));
      const runs = await fetchAllRows<{ athlete_id: string; start_time: string }>((from, to) => db
        .from('athlete_activities').select('athlete_id, start_time').or(RUNS_ONLY_OR).in('athlete_id', bare)
        .gte('start_time', `${addDaysToDateStr(since, -1)}T00:00:00Z`).order('start_time').order('id').range(from, to));
      const logs = new Set(runs.filter((r) => activityLocalDateStr(r.start_time) >= since).map((r) => r.athlete_id));
      for (const id of bare) if (!logs.has(id)) out.add(id);
    }
    return out;
  } catch (err) {
    console.error('who has nothing connected was not read (all are graded as before):', err);
    return new Set();
  }
}
