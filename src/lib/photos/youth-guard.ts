/**
 * R22 / R18 SOCIAL-PACK (narrowing only): photos a U21 youth runner is tagged in (photo_tags,
 * migration 214) are not shown to a non-staff adult, on the album routes (covers + album photos).
 * The youth closed world (lib/youth/world.ts) already hides a youth from adults on every surface
 * that asks callerVisibility; Drive photos had no person link, so a tagged photo of a minor reached
 * every member through the album grid.
 *
 * Staff: nothing hidden (they see what they see today). No youth rows: nothing hidden and only the
 * cached youth read. A failed youth read fails CLOSED ('all'): the caller gets no photos, not a
 * minor's. A photo_tags read error also fails closed; a missing table (214 not pasted) = no tags.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { youthAthleteIds, type YouthRead } from '@/lib/youth/world';
import { missingTable } from '@/lib/photos/tags';

type Viewer = { athleteId?: string | null; isStaff?: boolean };

const CHUNK = 200;

export async function youthTaggedPhotoIds(
  db: SupabaseClient,
  viewer: Viewer,
  photoIds: string[],
  youth?: YouthRead,
): Promise<Set<string> | 'all'> {
  if (viewer.isStaff || photoIds.length === 0) return new Set();
  const y = youth ?? (await youthAthleteIds(db));
  if (y.failed) return 'all';
  // A youth caller's own tags are theirs; only OTHER youth runners are hidden from them here
  // (a youth caller gets no albums at all anyway: isTestCaller).
  const ids = [...y.ids].filter((id) => id !== viewer.athleteId);
  if (ids.length === 0) return new Set();
  const out = new Set<string>();
  const unique = [...new Set(photoIds)];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const { data, error } = await db.from('photo_tags').select('photo_id, athlete_id')
      .in('photo_id', unique.slice(i, i + CHUNK)).in('athlete_id', ids);
    if (missingTable(error)) return new Set();
    if (error) return 'all';
    for (const r of (data || []) as Array<{ photo_id: string }>) out.add(r.photo_id);
  }
  return out;
}

/** `items` without the youth-tagged ones (`'all'` = none left). Pure. */
export function withoutYouthTagged<T>(items: T[], idOf: (t: T) => string, hidden: Set<string> | 'all'): T[] {
  if (hidden === 'all') return [];
  if (hidden.size === 0) return items;
  return items.filter((t) => !hidden.has(idOf(t)));
}
