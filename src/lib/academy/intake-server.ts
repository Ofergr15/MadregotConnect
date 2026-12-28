import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { inviteTokenSpent } from '@/lib/auth/invite-token';
import { errorCode } from '@/lib/errors/swallowed';
import { isInviteFresh, looksLikeToken, sourceFromParam } from './intake';
import { importPrefill, isImportedIntake, mergeIntake } from './sheet-import';

/** The step row that says staff were told of another address (register/route). Not a stage of the funnel. */
export const ADDRESS_NOTICE = 'address_notice';

/**
 * The public form's side of the funnel: whoever submits it gets a card, and that
 * card has `form` stamped.
 *
 * Before this the form wrote an athlete row and mailed the admin, and the funnel
 * never heard of it — the coach retyped every applicant by hand, and an applicant
 * who was invited from a card landed on the board a second time.
 *
 * Which card, in order:
 *   1. the invite token's card, if the link is still fresh (door A)
 *   2. a card with this email (door B, or door A with an expired link)
 *   3. a card already linked to the athlete row the form just wrote
 *   4. a new card, source 'instagram' or 'form' from `src`
 *
 * Never throws and never fails the submit: the applicant's form is the thing that
 * had to be saved, and a card that failed to appear is one the coach can still add.
 */
export async function recordFormCandidate(
  supabase: SupabaseClient,
  p: {
    name: string;
    email: string;
    phone: string | null;
    inviteToken?: unknown;
    src?: unknown;
    /** The pending academy row the form wrote; null for an existing member, whose
     *  row the form must not touch and whose link is the coach's call. */
    athleteId: string | null;
    /** The form's answers. Kept on the card too, because an existing member's own row is
     *  not the form's to write, and without this their answers lived only in one email. */
    intake?: Record<string, unknown> | null;
    /** `athleteId` was named by this card's link: no other card is linked to it. */
    onlyCard?: string | null;
  },
): Promise<string | null> {
  try {
    type Card = { id: string; email: string | null; phone: string | null; athlete_id: string | null; archived_at: string | null };
    const cols = 'id, email, phone, athlete_id, archived_at';
    let card: Card | null = null;

    if (looksLikeToken(p.inviteToken)) {
      const { data, error } = await supabase
        .from('academy_candidates')
        .select(`${cols}, invited_at`)
        .eq('invite_token', p.inviteToken)
        .maybeSingle();
      if (error && isMissingTable(error)) return null;
      // Not read is not "no card": a second one would be opened. The catch below ends the card step, as when it fails.
      if (error && !isMissingColumn(error)) throw error;
      if (data && isInviteFresh((data as any).invited_at)) card = data as Card;
    }

    if (!card) {
      const { data, error } = await supabase
        .from('academy_candidates')
        .select(cols)
        // eq, not ilike: `_` is an ilike wildcard and is common in addresses. Every
        // writer of this column lowercases it.
        .eq('email', p.email)
        .order('archived_at', { ascending: true, nullsFirst: true })
        .order('created_at', { ascending: true })
        .limit(1);
      if (error && isMissingTable(error)) return null;
      if (error) throw error;
      card = (data?.[0] as Card) ?? null;
    }

    if (!card && p.athleteId) {
      const { data, error } = await supabase
        .from('academy_candidates')
        .select(cols)
        .eq('athlete_id', p.athleteId)
        .maybeSingle();
      if (error) throw error;
      card = (data as Card) ?? null;
    }

    if (!card) {
      const { data, error } = await supabase
        .from('academy_candidates')
        .insert({
          name: p.name,
          email: p.email,
          phone: p.phone,
          source: sourceFromParam(p.src),
          athlete_id: p.athleteId,
        })
        .select(cols)
        .single();
      if (error) {
        if (!isMissingTable(error)) console.error('academy form: card insert failed:', errorCode(error));
        return null;
      }
      card = data as Card;
    } else {
      // Fill what the card lacks, never overwrite what staff typed. A person who came
      // back after being archived is back on the board: that is what submitting means.
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (!card.email) patch.email = p.email;
      if (!card.phone && p.phone) patch.phone = p.phone;
      if (card.archived_at) { patch.archived_at = null; patch.archived_reason = null; }
      const { error } = await supabase.from('academy_candidates').update(patch).eq('id', card.id);
      if (error) console.error('academy form: card update failed:', errorCode(error));
      if (!card.athlete_id && p.athleteId && (!p.onlyCard || p.onlyCard === card.id)) {
        // Separate write: the partial unique index refuses it when this athlete already
        // has another card, and that refusal must not also lose the phone above.
        const link = () => supabase.from('academy_candidates').update({ athlete_id: p.athleteId }).eq('id', card!.id);
        let { error: linkError } = await link();
        // An archived card that still holds the account gives it up: they came back, on this card.
        // Kept there, the account would read as turned down (manage-server archivedApplicants).
        if (linkError && String((linkError as { code?: string }).code) === '23505') {
          const { data: holder } = await supabase
            .from('academy_candidates').select('id, archived_at').eq('athlete_id', p.athleteId).maybeSingle();
          const h = holder as { id: string; archived_at: string | null } | null;
          if (h?.archived_at) {
            const { error: freeError } = await supabase.from('academy_candidates').update({ athlete_id: null }).eq('id', h.id).not('archived_at', 'is', null);
            if (!freeError) ({ error: linkError } = await link());
          }
        }
        if (linkError && String((linkError as any).code) !== '23505') {
          console.error('academy form: card link failed:', errorCode(linkError));
        }
      }
    }

    // Its own write, so a database without migration 128 loses only this.
    // Merged, so a card the academy's file opened keeps what the file said and the staff block
    // (sheet-import mergeIntake); any other card's intake is simply the form's.
    if (p.intake) {
      const prev = await supabase.from('academy_candidates').select('intake').eq('id', card.id).maybeSingle();
      if (prev.error) {
        // Not read is not "nothing there": written now, the form would erase what the file said and the staff block.
        if (!isMissingColumn(prev.error)) console.error('academy form: card intake not read, so not written:', errorCode(prev.error));
      } else {
        const intake = mergeIntake((prev.data as { intake?: unknown } | null)?.intake, p.intake);
        const { error: intakeError } = await supabase.from('academy_candidates').update({ intake }).eq('id', card.id);
        if (intakeError && !isMissingColumn(intakeError)) console.error('academy form: card intake failed:', errorCode(intakeError));
      }
    }

    // ignoreDuplicates: a second submit keeps the first date, which is when the form
    // was really filled; a coach's own correction of that date is not overwritten.
    await supabase
      .from('academy_candidate_events')
      .upsert(
        { candidate_id: card.id, stage: 'form', recorded_by: 'academy-form', note: 'הטופס מולא באתר' },
        { onConflict: 'candidate_id,stage', ignoreDuplicates: true },
      );

    return card.id;
  } catch (err) {
    console.error('academy form: candidate step threw:', errorCode(err));
    return null;
  }
}

/**
 * The prefill a personal link opens with. Only what staff already hold and the
 * invitee already knows about themselves: name, email, phone. Nothing from the
 * coach's side of the card, and nothing at all for a stale or unknown token, or once the
 * invitation has done its work: accepted, and the trainee has signed in (lib/auth/invite-token).
 */
export async function invitePrefill(
  supabase: SupabaseClient,
  token: unknown,
): Promise<{ name: string; email: string; phone: string; existing: boolean; imported?: boolean; fields?: Record<string, string> } | null> {
  if (!looksLikeToken(token)) return null;
  let { data, error }: { data: any; error: any } = await supabase
    .from('academy_candidates')
    .select('name, email, phone, source, invited_at, archived_at, athlete_id, accepted_at, intake')
    .eq('invite_token', token)
    .maybeSingle();
  if (error && isMissingColumn(error)) {
    ({ data, error } = await supabase.from('academy_candidates').select('name, email, phone, source, invited_at, archived_at, athlete_id, accepted_at').eq('invite_token', token).maybeSingle());
  }
  if (error) {
    if (!isMissingTable(error) && !isMissingColumn(error)) console.error('invite prefill failed:', errorCode(error));
    return null;
  }
  if (!data || !isInviteFresh(data.invited_at)) return null;
  if (data.accepted_at && data.athlete_id && await inviteTokenSpent(supabase, data.athlete_id)) return null;
  const base = { name: data.name || '', email: data.email || '', phone: data.phone || '', existing: data.source === 'existing' };
  // A card the academy's file opened: the trainee confirms what the file said (sheet-import
  // importPrefill — the trainee's own answers only, nothing staff-only, no coach name).
  if (base.existing && isImportedIntake(data.intake)) {
    return { ...base, imported: true, fields: importPrefill(data.intake) ?? {} };
  }
  // 'existing': somebody who already trains with us, updating details for the app.
  return base;
}
