/**
 * "Only You" in Strava → "רק אני" here (`feed_items.visibility = 'private'`, the state
 * PATCH /api/feed/items/[id] sets and lib/feed/private-run.ts reads). Migration 463.
 *
 * A NEW private run carries `strava_private: true` on its row, and the DB trigger writes its card
 * private in the same statement. This file handles everything after that:
 *
 *   Strava last time → now     what happens to the card
 *   visible → only me          private, also over a member's own "everyone"
 *   only me → only me          nothing: a member who opened the run here keeps it open
 *   only me → visible          back to the club ONLY when we made it private because of Strava and
 *                              the member never chose here (visibility_source = 'strava')
 *   not compared yet (NULL)    remember Strava's answer, touch nothing (runs from before 463)
 *
 * "Followers only" is not private, as before.
 */
import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { findStoredMatch, type StoredActivity } from '@/lib/activity-dedup';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

type Db = Pick<SupabaseClient, 'from'>;
type DbError = { code?: string; message?: string } | null;

export function isStravaPrivate(a: { private?: unknown; visibility?: unknown }): boolean {
  return a.private === true || a.visibility === 'only_me';
}

const fail = (what: string, error: DbError) => new Error(`${what}: ${error?.message ?? 'failed'}`);

/** Members stop seeing this run. Throws when it could not be written. */
async function hideCard(db: Db, activityId: string): Promise<void> {
  // A card nobody chose for: ours to give back later.
  const { error } = await db.from('feed_items').update({ visibility: 'private', visibility_source: 'strava' })
    .eq('activity_id', activityId).eq('visibility', 'club').is('visibility_source', null);
  if (error && !isMissingColumn(error)) throw fail('hide card', error);
  // Any other card that is still open (the member chose club or pack): private, still the member's.
  const { error: rest } = await db.from('feed_items').update({ visibility: 'private' })
    .eq('activity_id', activityId).neq('visibility', 'private');
  if (rest) throw fail('hide card', rest);
}

/** Back to the club, and only a card that is private because of Strava alone. */
async function reopenCard(db: Db, activityId: string): Promise<void> {
  const { error } = await db.from('feed_items').update({ visibility: 'club', visibility_source: null })
    .eq('activity_id', activityId).eq('visibility', 'private').eq('visibility_source', 'strava');
  if (error) throw fail('reopen card', error);
}

async function remember(db: Db, activityId: string, isPrivate: boolean): Promise<void> {
  const { error } = await db.from('athlete_activities').update({ strava_private: isPrivate }).eq('id', activityId);
  if (error && !isMissingColumn(error)) throw fail('strava_private', error);
}

/**
 * The run is private in Strava right now and that is news, whatever we remembered. Card first,
 * memory second: if the second write fails, the next sync sees the same change and repeats it.
 */
export async function hideRun(db: Db, activityId: string): Promise<void> {
  await hideCard(db, activityId);
  await remember(db, activityId, true);
}

/** One stored run, given what Strava said before (`was`) and now. */
export async function applyStravaPrivacy(db: Db, activityId: string, was: boolean, now: boolean): Promise<void> {
  if (was === now) return;
  if (now) return hideRun(db, activityId);
  await reopenCard(db, activityId);
  await remember(db, activityId, false);
}

export type StoredRun = StoredActivity & { id: string; strava_activity_id?: number | null };
export type ListedActivity = {
  id: number; private?: boolean; visibility?: string;
  start_date_local: string; distance?: number; elapsed_time?: number | null;
};

/**
 * Which stored row each listed activity speaks for. A row holding the activity's own Strava id;
 * else the copy another source stored (Garmin wins over Strava, so the Strava recording has no row).
 * People upload a run twice and hide the second copy: a copy from another source is private only
 * when every Strava recording of it is.
 */
export function privacyByRow(activities: ListedActivity[], stored: StoredRun[]): Map<string, boolean> {
  const byStrava = new Map(stored.filter((r) => r.strava_activity_id).map((r) => [Number(r.strava_activity_id), r.id]));
  const others = stored.filter((r) => !r.strava_activity_id);
  const out = new Map<string, boolean>();
  for (const a of activities) {
    const now = isStravaPrivate(a);
    const own = byStrava.get(Number(a.id));
    if (own) { out.set(own, now); continue; }
    const twin = findStoredMatch(others, a.start_date_local, a.distance ?? 0, a.elapsed_time);
    if (twin) out.set(twin.id, (out.get(twin.id) ?? true) && now);
  }
  return out;
}

const CHUNK = 100;

/** Compare a sync's activity list with what is stored. Never throws: the sync goes on without it. */
export async function syncStravaPrivacy(
  db: Db, athleteId: string, activities: ListedActivity[], stored: StoredRun[],
): Promise<void> {
  try {
    const now = privacyByRow(activities, stored);
    if (!now.size) return;
    // Its own read, not a column on the sync's main one: before 463 it fails alone.
    const marks = await fetchAllRows<{ id: string; strava_private: boolean | null }>((from, to) => db
      .from('athlete_activities').select('id, strava_private').eq('athlete_id', athleteId).order('id').range(from, to));
    const first: Record<'true' | 'false', string[]> = { true: [], false: [] };
    for (const { id, strava_private: was } of marks) {
      const is = now.get(id);
      if (is === undefined) continue;
      if (was == null) { first[`${is}`].push(id); continue; }
      try {
        await applyStravaPrivacy(db, id, was, is);
      } catch (e) {
        console.error('strava privacy: not applied, next sync repeats it:', id, errorCode(e));
      }
    }
    for (const is of [true, false]) {
      const ids = first[`${is}`];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const { error } = await db.from('athlete_activities').update({ strava_private: is })
          .in('id', ids.slice(i, i + CHUNK)).is('strava_private', null);
        if (error) console.warn('strava privacy: first comparison not stored:', errorCode(error));
      }
    }
  } catch (e) {
    if (!isMissingColumn(e)) console.error('strava privacy: comparison skipped:', errorCode(e));
  }
}
