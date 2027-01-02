import type { createServerClient } from '@/lib/supabase/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { isOnlineByRule, TRACK_RULE_COLS, trackFromFormOn, type TrackRow } from './track-rule';

/**
 * The academy's pack of the injured, and its one rule (the owner, 2.1.2027): a trainee of ONLINE is not put in it. They move to TEAMS first.
 * Asked on the server by every route that puts somebody in a level, so an older app and the website are held to it too.
 */
type Db = ReturnType<typeof createServerClient>;

export const INJURED_KIND = 'injured';
export const ONLINE_NOT_INJURED = 'online_not_injured';

const WORD = 'פצועים';

/** By the mark it was opened with, which a new name does not take away; by the name for a pack that has no mark. */
export const isInjuredBand = (b: { name?: string | null; pace_profile?: unknown } | null | undefined): boolean =>
  (b?.pace_profile as { kind?: unknown } | null | undefined)?.kind === INJURED_KIND || !!b?.name?.includes(WORD);

/** Who of these is in ONLINE, without whoever is in `there` already. Throws when it was not read. */
export async function onlineOf(db: Db, ids: string[], there?: string): Promise<Set<string>> {
  const out = new Set<string>();
  if (!ids.length) return out;
  const cols = `id, is_academy, academy_band_id, academy_track${(await trackFromFormOn(db)) ? `, ${TRACK_RULE_COLS}` : ''}`;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('athletes').select(cols).in('id', ids.slice(i, i + 100));
    if (error) {
      if (isSchemaMissing(error)) return out;   // no tracks in this database
      throw error;
    }
    for (const r of (data ?? []) as unknown as Array<TrackRow & { id: string; academy_band_id?: string | null }>) {
      if (isOnlineByRule(r) && (!there || r.academy_band_id !== there)) out.add(r.id);
    }
  }
  return out;
}

/** Who of these may not be put in this level. `track`: the one chosen for them in the same step. Throws when it was not read, and then nobody is moved. */
export async function keptOutOf(db: Db, bandId: string | null | undefined, ids: string[], track?: 'teams' | 'online'): Promise<Set<string>> {
  if (!bandId || !ids.length || track === 'teams') return new Set();
  const { data, error } = await db.from('academy_bands').select('name, pace_profile').eq('id', bandId).maybeSingle();
  if (error) throw error;
  if (!isInjuredBand(data as { name: string | null; pace_profile: unknown } | null)) return new Set();
  return track === 'online' ? new Set(ids) : onlineOf(db, ids, bandId);
}
