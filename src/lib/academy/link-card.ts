import type { SupabaseClient } from '@supabase/supabase-js';
import { endChatSession } from '@/lib/stream/end-chat';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/** Staff read it on the archived card as it is. */
export const MERGED_REASON = 'אוחד עם הכרטיס מהטופס';

interface Linkable { id: string; academy_intake?: unknown }

/**
 * Puts an applicant's card on the account the person already has. The form's answers follow, and the account the form
 * opened (never let in, now nobody's) is deleted, or marked removed when something still references it.
 *
 * `taken`: the account holds another card that somebody works with. A card the academy's file opened, which nobody
 * invited or accepted yet, is not that: the same person is in the file AND sent the form (Omer, 2.1.2027), so it steps
 * aside into the archive. Throws on a failed read, before anything is written.
 */
export async function linkCard(db: SupabaseClient, cardId: string, athlete: Linkable, touch: Record<string, unknown>): Promise<{ result: 'linked'; removedDuplicate: boolean } | { result: 'taken' | 'failed' }> {
  const athleteId = athlete.id;
  // What the card points at now. A form applicant's card points at the account the form opened.
  let { data: card, error: cardError }: { data: { id: string; athlete_id?: string | null; intake?: unknown } | null; error: { code?: string; message?: string } | null } = await db
    .from('academy_candidates').select('id, athlete_id, intake').eq('id', cardId).maybeSingle();
  if (cardError && isMissingColumn(cardError)) {
    ({ data: card, error: cardError } = await db.from('academy_candidates').select('id, athlete_id').eq('id', cardId).maybeSingle());
  }
  if (cardError) throw cardError;
  const previousId = card?.athlete_id ? String(card.athlete_id) : null;
  let previous: Record<string, unknown> | null = null;
  if (previousId && previousId !== athleteId) {
    const { data, error } = await db.from('athletes').select('id, approved, onboarding_status, academy_intake').eq('id', previousId).maybeSingle();
    // Asked before the card moves: the account the form opened would stay behind as a second one.
    if (error) throw error;
    previous = data ?? null;
  }

  const point = () => db.from('academy_candidates').update({ ...touch, athlete_id: athleteId }).eq('id', cardId);
  let { error } = await point();
  // The partial unique index on `athlete_id`: this account has a card already.
  if (error && String(error.code) === '23505') {
    const aside = await setFileCardAside(db, athleteId, cardId, touch);
    if (!aside) return { result: 'taken' };
    ({ error } = await point());
    if (error) await aside();
  }
  if (error) return { result: 'failed' };

  // The form's answers follow the person. Never over answers the account already has.
  const answers = card?.intake ?? previous?.academy_intake ?? null;
  if (answers && !athlete.academy_intake) await db.from('athletes').update({ academy_intake: answers }).eq('id', athleteId);

  // Only an account the form opened, never let in: never a runner.
  let removedDuplicate = false;
  if (previousId && previous && previous.approved !== true && previous.onboarding_status === 'academy_pending') {
    const { error: deleteError } = await db.from('athletes').delete().eq('id', previousId);
    if (!deleteError) removedDuplicate = true;
    else {
      const { error: removeError } = await db.from('athletes').update({ status: 'removed' }).eq('id', previousId);
      removedDuplicate = !removeError;
      if (!removeError) await endChatSession(previousId, db as never); // best effort, logged there
    }
  }
  return { result: 'linked', removedDuplicate };
}

/** The untouched card of the academy's file leaves the account. Null = the card there is another kind, and stays. Otherwise: puts it back. */
async function setFileCardAside(db: SupabaseClient, athleteId: string, keep: string, touch: Record<string, unknown>): Promise<(() => Promise<void>) | null> {
  const { data, error } = await db.from('academy_candidates').select('id, source, invited_at, accepted_at, archived_at')
    .eq('athlete_id', athleteId).neq('id', keep).maybeSingle();
  if (error) throw error;
  const old = data as { id: string; source: string | null; invited_at: string | null; accepted_at: string | null; archived_at: string | null } | null;
  if (!old || old.source !== 'import' || old.invited_at || old.accepted_at || old.archived_at) return null;
  const { data: moved, error: moveError } = await db.from('academy_candidates')
    .update({ ...touch, athlete_id: null, archived_at: new Date().toISOString(), archived_reason: MERGED_REASON })
    .eq('id', old.id).is('invited_at', null).is('accepted_at', null).select('id');
  if (moveError) throw moveError;
  if (!moved?.length) return null;
  return async () => { await db.from('academy_candidates').update({ athlete_id: athleteId, archived_at: null, archived_reason: null }).eq('id', old.id); };
}
