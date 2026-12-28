import type { SupabaseClient } from '@supabase/supabase-js';
import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { easyMarks, easySeenInUse } from '@/lib/watch/easy-hold';

/**
 * For the doors by which somebody stops being a runner of a pack: into the academy, out of the club, and back. Asked BEFORE the change, for leaving
 * disconnects their watch, and the answer is what to do after it. It never fails the door: an easy week that could not be ended goes on holding,
 * which keeps the pack's workouts off the watch, and staff can still return them on the runner's page. Where nobody was seen to use this, a failed
 * read is no news: leaving is then what it was before there were easy weeks, also in the log.
 */
export async function easyWeekEnds(client: SupabaseClient | ReturnType<typeof createServerClient>, athleteId: string, by: string | null): Promise<() => Promise<void>> {
  const db = client as ReturnType<typeof createServerClient>;
  const failed = (err: unknown) => console.error('[easy-week] not ended, it goes on holding:', errorCode(err));
  try {
    if (!(await easyMarks(db, [athleteId], { sure: true })).get(athleteId)?.on) return async () => {};
    const { data } = await db.from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle();
    const auth = (data as { garmin_auth?: unknown } | null)?.garmin_auth ?? undefined;
    return async () => {
      try {
        const { endEasyWeek } = await import('./easy-week-server');
        await endEasyWeek(db, { athleteId, by, auth });
      } catch (err) { failed(err); }
    };
  } catch (err) {
    if (easySeenInUse()) failed(err);
    return async () => {};
  }
}

/**
 * After Garmin was connected again, before anything is sent (lib/watch/reconnect.ts). Nothing for whoever never had an easy week. Answers the days
 * the pack's workout is not to be sent for, because the easy run of that day was run. Never throws.
 */
export async function easyWeekConnected(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<ReadonlySet<string>> {
  try {
    if (!(await easyMarks(db, [athleteId], { sure: true })).has(athleteId)) return new Set();
    const { easyAfterConnect } = await import('./easy-week-server');
    return await easyAfterConnect(db, athleteId);
  } catch (err) {
    // The runner's page says what is left there, and "send again" is on it.
    console.error('[easy-week] not cleared after connecting:', errorCode(err));
    return new Set();
  }
}
