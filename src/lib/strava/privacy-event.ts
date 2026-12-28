/**
 * A Strava webhook `update` that says the run's privacy changed. Its own short path, because a
 * whole-athlete sync is held back by the cooldown and by a sync already running, and neither may
 * delay hiding a run.
 *
 * The event is unsigned, so Strava is asked about the one activity. When it can't be asked
 * (rate limit, dead token, 404 for a grant without private activities), "now private" is
 * believed and "now visible" is not. A forged event can therefore only hide a run, and the next
 * sync gives it back.
 */
import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { findCrossSourceDuplicate } from '@/lib/activity-dedup';
import { decrypt } from '@/lib/encryption';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { StravaClient, type StravaActivity, type StravaTokens } from './client';
import { getValidStravaToken } from './enrich';
import { applyStravaPrivacy, hideRun, isStravaPrivate } from './privacy';

type Db = ReturnType<typeof createServerClient>;

async function askStrava(db: Db, athlete: { id: string; strava_auth?: unknown }, activityId: number): Promise<StravaActivity | null> {
  try {
    if (typeof athlete.strava_auth !== 'string') return null;
    const token = await getValidStravaToken(db, athlete.id, decrypt(athlete.strava_auth) as StravaTokens);
    return token ? await new StravaClient(token).getActivity(activityId) : null;
  } catch (e) {
    console.warn('strava privacy event: Strava not asked:', errorCode(e));
    return null;
  }
}

/** 'not_stored' = we don't have the run; importing it reads the current mark. Throws on a failed write. */
export async function applyPrivacyEvent(
  db: Db,
  event: { owner_id: number; object_id: number; private: boolean },
  mayAsk: () => boolean,
): Promise<'done' | 'not_stored' | 'unknown_owner'> {
  const { data: athlete, error } = await db.from('athletes').select('id, strava_auth').eq('strava_athlete_id', event.owner_id).maybeSingle();
  if (error) throw new Error(`athlete lookup failed: ${error.message}`);
  if (!athlete) return 'unknown_owner';

  const { data: own, error: rowError } = await db.from('athlete_activities').select('id')
    .eq('athlete_id', athlete.id).eq('strava_activity_id', event.object_id).limit(1).maybeSingle();
  if (rowError) throw new Error(`activity lookup failed: ${rowError.message}`);

  const activity = mayAsk() ? await askStrava(db, athlete, event.object_id) : null;
  let rowId = own?.id as string | undefined;
  if (!rowId && activity) {
    // Garmin's copy of the run is the one stored.
    const twin = await findCrossSourceDuplicate(db, athlete.id, activity.start_date_local, activity.distance ?? 0, activity.elapsed_time);
    if (twin && twin.source !== 'strava') rowId = twin.id;
  }
  if (!rowId) return 'not_stored';

  if (activity ? isStravaPrivate(activity) : event.private) {
    // Already known to be private: the member may have opened it here since.
    if ((await lastMark(db, rowId)) !== true) await hideRun(db, rowId);
  } else if (activity) {
    if ((await lastMark(db, rowId)) === true) await applyStravaPrivacy(db, rowId, true, false);
  }
  return 'done';
}

async function lastMark(db: Db, rowId: string): Promise<boolean | null> {
  const { data, error } = await db.from('athlete_activities').select('strava_private').eq('id', rowId).maybeSingle();
  if (error && !isMissingColumn(error)) throw new Error(`strava_private read failed: ${error.message}`);
  return (data as { strava_private?: boolean | null } | null)?.strava_private ?? null;
}

/** Per-owner cap on the question above (per instance): Strava's quota is the whole club's. */
export function createAskBudget(max = 10, windowMs = 60_000) {
  const asked = new Map<string, number[]>();
  return {
    take(owner: string, now = Date.now()): boolean {
      const recent = (asked.get(owner) ?? []).filter((t) => now - t < windowMs);
      const ok = recent.length < max;
      if (ok) recent.push(now);
      asked.set(owner, recent);
      return ok;
    },
    reset: () => asked.clear(),
  };
}
