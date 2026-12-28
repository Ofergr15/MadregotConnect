import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { chosenTrack, type AcademyTrack } from './online';
import { ACADEMY_TRACK_AUDIENCE_FEATURE, audienceTrack, type TrackAudienceCounts } from './track-audience';
import { isU21 } from './u21';

type Db = ReturnType<typeof createServerClient>;
type Row = { id: string; academy_track?: string | null; is_youth?: boolean | null; role?: string | null; extra_roles?: unknown };
const COLS = 'id, academy_track, is_youth, role, extra_roles';

/** What the STAFF chose, never the form's answer. Under 21 has no track. */
const marked = (r: Row): AcademyTrack | null => (isU21(r) ? null : chosenTrack(r.academy_track));

/** The academy members staff put in this track. Throws when not read: that is neither nobody nor the whole academy. */
export async function trackMemberIds(db: Db, track: AcademyTrack, opts: { activeOnly?: boolean } = {}): Promise<string[]> {
  let q = db.from('athletes').select(COLS).eq('coach_id', COACH_ID).eq('is_academy', true).eq('academy_track', track);
  if (opts.activeOnly) q = q.eq('status', 'active');
  const { data, error } = await q;
  if (error) throw error;
  return ((data || []) as Row[]).filter((r) => marked(r) === track).map((r) => r.id);
}

/** The marked track of each of these; without one, or before migration 411, they are not in the answer. Throws when not read. */
export async function markedTracks(db: Db, ids: string[]): Promise<Map<string, AcademyTrack>> {
  const out = new Map<string, AcademyTrack>();
  if (!ids.length) return out;
  const { data, error } = await db.from('athletes').select(COLS).in('id', ids).eq('is_academy', true);
  if (error) {
    if (isMissingColumn(error)) return out;
    throw error;
  }
  for (const r of (data || []) as Row[]) { const t = marked(r); if (t) out.set(r.id, t); }
  return out;
}

/** The track of one person, read only when one of these audiences is about a track. */
export async function trackIfAsked(db: Db, id: string, audiences: Array<string | null | undefined>): Promise<AcademyTrack | null> {
  return audiences.some(audienceTrack) ? (await markedTracks(db, [id])).get(id) ?? null : null;
}

/** Active academy members by marked track. `unmarked`: no track chosen; a message to one track misses them. Under 21 has no track to choose, so they are in no number. */
export async function trackAudienceCounts(db: Db): Promise<TrackAudienceCounts> {
  const { data, error } = await db.from('athletes').select(COLS).eq('coach_id', COACH_ID).eq('is_academy', true).eq('status', 'active');
  if (error) throw error;
  const out: TrackAudienceCounts = { teams: 0, online: 0, unmarked: 0 };
  for (const r of ((data || []) as Row[]).filter((x) => !isU21(x))) { const t = marked(r); out[t === 'online' ? 'online' : t === 'frontal' ? 'teams' : 'unmarked'] += 1; }
  return out;
}

export const trackAudienceOn = (db: Db): Promise<boolean> => clubSwitchOn(ACADEMY_TRACK_AUDIENCE_FEATURE, db);
