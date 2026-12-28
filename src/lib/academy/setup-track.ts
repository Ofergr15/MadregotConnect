import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { ACADEMY_ONLINE_FEATURE, ACADEMY_TRACK_CHOICE_FEATURE, chosenTrack, type AcademyTrack } from './online';
import { trackFromFormOn } from './track-rule';
import { u21Among } from './u21';

/** The track the staff chose (null = nobody yet), and whether this caller may choose it. */
export interface SetupTrack { value: AcademyTrack | null; canSet: boolean }

/**
 * The real track, for the coach's form beside "סוג הליווי" (`academy_track_from_form`). The caller already passed that form's
 * gate. `canSet` says what PUT /api/academy/online/track would answer; the choice itself is made there, not here.
 * A coach hears only a track that was chosen; that nobody chose is for the manager.
 * undefined = say nothing: the switch is off, not in the academy, under 21, before migration 411, or it was not read.
 */
export async function setupTrack(db: ReturnType<typeof createServerClient>, caller: VerifiedCaller, athleteId: string): Promise<SetupTrack | undefined> {
  try {
    if (!(await trackFromFormOn(db))) return undefined;
    const { data, error } = await db.from('athletes').select('is_academy, academy_track').eq('id', athleteId).maybeSingle();
    if (error && !isMissingColumn(error)) throw error;
    const row = data as { is_academy?: boolean | null; academy_track?: string | null } | null;
    if (error || !row?.is_academy || (await u21Among(db, [athleteId])).has(athleteId)) return undefined;
    const me = caller.athleteId, manager = isAcademyManager(caller), value = chosenTrack(row.academy_track);
    if (!value && !manager) return undefined;
    const canSet = !!me && !caller.viewingAsBy && manager
      && ((await isFeatureEnabled(ACADEMY_TRACK_CHOICE_FEATURE, me, db)) || (await isFeatureEnabled(ACADEMY_ONLINE_FEATURE, me, db)));
    return { value, canSet };
  } catch (e) {
    console.error('[academy/trainee-setup] track not read:', errorCode(e));
    return undefined;
  }
}
