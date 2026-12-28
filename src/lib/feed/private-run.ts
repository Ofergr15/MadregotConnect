import type { SupabaseClient } from '@supabase/supabase-js';
import { mayActFor, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { areaCutOn } from '@/lib/privacy/hidden-areas';
import { onlyMeHidden } from '@/lib/feed/only-me';

/**
 * ROLE-AUDIT S2, by id: a run its author marked "רק אני" (`feed_items.visibility = 'private'`,
 * PATCH /api/feed/items/[id]) reads as not there to anyone but the author, staff and the super
 * user — on every route that serves a run by its activity id (details, stream, analysis, kudos)
 * and in search, not only in the feed list.
 *
 * The flag lives on the run's feed card, so the answer is "does a live card for this activity
 * say private". A failed read keeps the answer the route gave before this check (the run shows,
 * and the stats the runner hid in the share sheet stay masked by their own fail-closed read):
 * a feed_items hiccup must not turn every teammate's run into a 404. The author and staff never
 * pay the read. With `route_area_cut` on (lib/privacy/hidden-areas.ts) a failed read hides the run
 * instead, on these by-id routes; opening it again asks again.
 *
 * With `only_me_everywhere` on (lib/feed/only-me) a second copy of a marked run is hidden here as the run is, and a failed read
 * of the marks hides the run.
 */
type Caller = Pick<VerifiedCaller, 'isSuperUser' | 'isStaff' | 'athleteId'>;

type Db = Pick<SupabaseClient, 'from'>;

export async function runPrivateFromCaller(
  db: Db,
  caller: Caller,
  activityId: string,
  ownerId: string | null | undefined,
): Promise<boolean> {
  if (ownerId && mayActFor(caller, ownerId)) return false;
  if (!ownerId && (caller.isStaff || caller.isSuperUser)) return false;
  const [{ ids, failed }, copies] = await Promise.all([
    readPrivateIds(db, [activityId]), onlyMeHidden(db, caller, [{ id: activityId, athlete_id: ownerId }]),
  ]);
  if (copies.ids.has(activityId)) return true;
  return failed ? areaCutOn(db as SupabaseClient) : ids.has(activityId);
}

/**
 * The runs to leave out of a list or a name row for this caller: other members' runs marked private.
 * Fails CLOSED, unlike the by-id check below: a row missing for a moment costs nothing, so when the
 * marks can't be read every other member's run is left out. Staff and the runner see all.
 */
export async function runsToLeaveOut(
  db: Db, caller: Caller, runs: Array<{ id: string; athlete_id: string; start_time?: string; distance?: number; duration?: number }>,
): Promise<Set<string>> {
  if (caller.isStaff || caller.isSuperUser) return new Set();
  const others = runs.filter((r) => r.athlete_id !== caller.athleteId).map((r) => r.id);
  const copiesRead = onlyMeHidden(db, caller, runs);
  const out = new Set<string>();
  try {
    for (let i = 0; i < others.length; i += 150) {
      const { data, error } = await db.from('feed_items').select('activity_id, visibility').in('activity_id', others.slice(i, i + 150));
      if (error) return new Set(others);
      for (const f of (data || []) as Array<{ activity_id: string; visibility?: unknown }>) if (f.visibility === 'private') out.add(f.activity_id);
    }
    for (const id of (await copiesRead).ids) out.add(id);
    return out;
  } catch {
    return new Set(others);
  }
}

/** Which of these activities carry a live feed card marked private. A failed read: none. */
export async function privateActivityIds(db: Db, activityIds: string[]): Promise<Set<string>> {
  return (await readPrivateIds(db, activityIds)).ids;
}

async function readPrivateIds(db: Db, activityIds: string[]): Promise<{ ids: Set<string>; failed: boolean }> {
  if (!activityIds.length) return { ids: new Set(), failed: false };
  try {
    const { data, error } = await db
      .from('feed_items')
      .select('activity_id, visibility')
      .in('activity_id', activityIds)
      .is('deleted_at', null);
    if (error) return { ids: new Set(), failed: true };
    const out = new Set<string>();
    for (const f of (data || []) as Array<{ activity_id: string | null; visibility?: unknown }>) {
      if (f.activity_id && f.visibility === 'private') out.add(f.activity_id);
    }
    return { ids: out, failed: false };
  } catch {
    return { ids: new Set(), failed: true };
  }
}
