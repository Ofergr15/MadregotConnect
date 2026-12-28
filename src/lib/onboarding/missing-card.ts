import type { SupabaseClient } from '@supabase/supabase-js';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { TRACK_RULE_COLS, trackByRule, trackFromFormOn, type TrackRow } from '@/lib/academy/track-rule';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { switchedOn } from '@/lib/auth/sign-in-record';
import { withAppleSource } from '@/lib/data-sources/no-source';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';

/**
 * What the app's one "what is still missing" card needs and GET /api/onboarding does not say yet
 * (`native_completeness_card`, off). About the caller only, and it goes out as `card`, beside the counts: those stay as they are.
 *
 * A field that could not be read is not there, and the app then does not ask about it. No `card` at all = the switch is off,
 * somebody views the app as this person, or it could not be told whether they are under 21.
 */
export interface MissingCard {
  /** false = under 21: no card, and nothing else is said. */
  applicable: boolean;
  /** An iPhone of theirs shares Apple Health or takes workouts: the staff list's own rule (lib/data-sources/no-source). */
  source?: { appleHealth: boolean };
  /** At least one run of any kind. Staff with none are not asked for a watch. */
  runs?: boolean;
  /** `requested` = a request, or a move that has its day. `not_for_you` = in the academy only.
   *  With `academy_track_from_form` on, a trainee of the packs track with no pack is `none` or `requested`, as in the club. */
  pack?: 'none' | 'requested' | 'set' | 'not_for_you';
}

type Caller = { athleteId: string; role?: string | null; roles?: string[] | null; viewingAsBy?: string | null };
type Row = { group_id: string | null; is_academy: boolean | null; birth_date: string | null; role: string | null; is_youth?: boolean | null };

/** undefined = not read. */
async function told<T>(work: PromiseLike<T>): Promise<T | undefined> {
  try { return await work; } catch { return undefined; }
}

async function readRow(db: SupabaseClient, id: string): Promise<Row | null> {
  const read = (more: string) => db.from('athletes').select(`group_id, is_academy, birth_date, role${more}`).eq('id', id).maybeSingle();
  let { data, error } = await read(', is_youth');
  if (error && isMissingColumn(error, 'is_youth')) ({ data, error } = await read(''));   // before migration 414: no such mark
  return error ? null : (data as unknown as Row | null);
}

async function hasRuns(db: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await db.from('athlete_activities').select('id').eq('athlete_id', id).or(RUNS_ONLY_OR).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

async function packWaits(db: SupabaseClient, id: string): Promise<boolean> {
  const [asked, move] = await Promise.all([
    db.from('group_change_requests').select('id').eq('athlete_id', id).eq('status', 'pending').limit(1),
    db.from('athletes').select('pending_group_id').eq('id', id).maybeSingle(),
  ]);
  if (asked.error || move.error) throw asked.error ?? move.error;
  return (asked.data ?? []).length > 0 || !!(move.data as { pending_group_id?: string | null } | null)?.pending_group_id;
}

/** A trainee with no pack: is it one of the packs track, who can have one? Off = no, as before. Throws when it was not read. */
async function inPacksTrack(client: ReturnType<typeof createServerClient>, id: string): Promise<boolean> {
  if (!(await trackFromFormOn(client))) return false;
  const { data, error } = await client.from('athletes').select(`is_academy, academy_track, ${TRACK_RULE_COLS}`).eq('id', id).maybeSingle();
  if (error) throw error;
  return !!data && trackByRule(data as unknown as TrackRow) === 'frontal';
}

/** Never throws: the answer it is part of does not fail because of it. */
export async function missingCard(client: ReturnType<typeof createServerClient>, me: Caller): Promise<MissingCard | undefined> {
  if (me.viewingAsBy) return undefined;
  const db = client as unknown as SupabaseClient;
  try {
    if (!(await switchedOn('native_completeness_card', db, async () => me.athleteId)).on) return undefined;
    const row = await readRow(db, me.athleteId);
    if (!row) return undefined;
    if ([row.role, me.role, ...(me.roles ?? [])].includes('u21') || isUnder21(row)) return { applicable: false };

    const academyOnly = !row.group_id && row.is_academy === true;
    const packsTrack = academyOnly ? await told(inPacksTrack(client, me.athleteId)) : false;
    const settled = row.group_id ? 'set' as const : academyOnly && packsTrack === false ? 'not_for_you' as const : null;
    const [apple, runs, waits] = await Promise.all([
      told(withAppleSource(client, [me.athleteId])),
      told(hasRuns(db, me.athleteId)),
      settled || packsTrack === undefined ? undefined : told(packWaits(db, me.athleteId)),
    ]);
    const pack = settled ?? (waits === undefined ? undefined : waits ? 'requested' as const : 'none' as const);
    return {
      applicable: true,
      ...(apple ? { source: { appleHealth: apple.has(me.athleteId) } } : {}),
      ...(runs === undefined ? {} : { runs }),
      ...(pack ? { pack } : {}),
    };
  } catch {
    return undefined;
  }
}
