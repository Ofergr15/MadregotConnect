import { isClubNumber } from './bands';
import { FORM_MAIL_OFF } from '@/lib/academy/form-mail-off';
import { mailPerson } from '@/lib/onboarding/mail-person';
import { randomBytes } from 'crypto';
import { importProfileColumns } from '@/lib/academy/import-form';
import { approvedAppLink } from '@/lib/onboarding/app-link';
import { syncApprovedJoiner } from '@/lib/onboarding/approval-sync';
import { NextResponse } from 'next/server';
import { hasRole } from '@/lib/auth/roles';
import { NOT_REMOVED, accountNotActiveResponse, wroteNothing } from '@/lib/auth/account-inactive';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isStaffRole, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { apiError } from '@/lib/api-error';
import { releaseFromMaintenance } from '@/lib/maintenance-release';
import {
  academyAcceptedEmail, academyMoveInEmail, notifyAcademyAccepted, notifyAcademyMoveIn,
  type BuiltEmail, type SendResult,
} from '@/lib/email';
import { notifyAthlete } from '@/lib/push';
import { BACK_IN, writeDated } from '@/lib/admin/leaving-date';
import { academyApprovalCopy, academyTraineeComingCopy, academyTraineesAssignedCopy } from '@/lib/notifications/copy';
import { inviteUrl, isInviteFresh } from './intake';
import { keptOutOf, ONLINE_NO_PACK, onlineOf } from './injured-band';
import { packCoachId, setPackCoach, standingCoaches, type PackCoach } from './pack-coach';
import { staffLevelOf, trackColumn, withPlace, type PlaceTrack } from './place';
import { u21Among } from './u21';
import { isAcademyManager, setPairCoaches } from './pairing-server';
import { coachIdsOf, hasTraineeCoachesTable, joinHebrewList } from './trainee-coaches';
import { academyThreadUrl, academySetupUrl } from './deep-links';
import { applyAcademyMembership } from './membership-server';
import { removedAccountRefusal } from './removed-account';
import { canTakeTrainees } from '@/lib/academy/coaches';
import { addressCarriesPowers, privilegedEmailResponse } from '@/lib/auth/invite-token';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { errorCode } from '@/lib/errors/swallowed';
import { addressesDiffer, emailChangedResponse, emailInUseResponse, emailMismatchResponse, sameAddress } from './accept-address';

/**
 * The funnel's two outward actions: send somebody the form, and let them in.
 *
 * Both are open to the manager and to academy coaches (canAdmitToAcademy); both
 * have a preview that builds the very mail the send would, so the sheet shows what
 * will arrive. Neither is reachable from outside staff.
 */

const NEEDS_126 = () =>
  NextResponse.json(
    { error: 'Invites are not available yet — migration 126 has not been applied.', code: 'needs-126' },
    { status: 409 },
  );

type Card = { id: string; name: string; email: string | null; source?: string | null; athlete_id: string | null; invite_token?: string | null; invited_at?: string | null };

/** The pack this account already has, when it still takes them: open, and they are not in ONLINE. */
async function packSetAhead(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<string | null> {
  const own = await db.from('athletes').select('academy_band_id').eq('id', athleteId).maybeSingle();
  if (own.error) {
    if (isMissingColumn(own.error)) return null;
    throw own.error;
  }
  const bandId = (own.data as { academy_band_id?: string | null } | null)?.academy_band_id;
  if (!bandId) return null;
  const { data, error } = await db.from('academy_bands').select('id, active').eq('id', bandId).maybeSingle();
  if (error) throw error;
  return data && (data as { active?: boolean | null }).active !== false && !(await onlineOf(db, [athleteId])).size ? bandId : null;
}

async function readCard(id: string): Promise<{ card: Card | null; hasInviteColumns: boolean }> {
  const supabase = createServerClient();
  const full = await supabase
    .from('academy_candidates')
    .select('id, name, email, source, athlete_id, invite_token, invited_at')
    .eq('id', id)
    .maybeSingle();
  if (!full.error) return { card: (full.data as Card) ?? null, hasInviteColumns: true };
  if (!isMissingColumn(full.error)) throw full.error;
  const base = await supabase.from('academy_candidates').select('id, name, email, athlete_id').eq('id', id).maybeSingle();
  if (base.error) throw base.error;
  return { card: (base.data as Card) ?? null, hasInviteColumns: false };
}

/**
 *   { action: 'invite', send: false }
 *
 * "Copy link" (for WhatsApp): the token is minted and stamped, and no mail goes. A link that went stale is refreshed, not replaced,
 * so an old WhatsApp message keeps working once it is re-sent.
 */
export async function inviteAction(id: string, caller: VerifiedCaller, body: any): Promise<Response> {
  const { card, hasInviteColumns } = await readCard(id);
  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const token = card.invite_token || randomBytes(16).toString('hex');
  const url = inviteUrl(token);

  // Only the link: no mail goes with the form. An installed app that still asks for one is told so, and nothing is marked.
  if (body?.preview || body?.send !== false) return FORM_MAIL_OFF();
  if (!hasInviteColumns) return NEEDS_126();
  const now = new Date().toISOString();
  const { error } = await createServerClient()
    .from('academy_candidates')
    .update({ invite_token: token, invited_at: now, updated_at: now })
    .eq('id', id);
  if (error) return NextResponse.json({ error: 'Failed to save the invite' }, { status: 500 });

  return NextResponse.json({ ok: true, url, invitedAt: now, email: null, wasFresh: isInviteFresh(card.invited_at) });
}

/**
 *   { action: 'accept', coachIds?: string[], coachId?, bandId?: string | null, keepCoach?: boolean, preview?: boolean, confirmedEmail?: string }
 *
 * `bandId`: the academy pack they go into, 5 to 9 or one that staff opened. In TEAMS the coach is the pack's own, whoever was named (pack-coach).
 * null = no pack for now. Absent (an older app): no pack, but for the level staff chose on the card. `keepCoach`: the coach chosen here is
 * the pack's from now on, when it has none.
 *
 * `confirmedEmail`: which address is right, when the card's and the account's differ (accept-address). Without it: 409.
 *
 * Needs the athlete row: the form writes one for every applicant, and a card that
 * came some other way is linked first (the card's link row). Then, in order:
 *
 *   1. out of the maintenance window — as the approvals list does, and for the
 *      same reason: approving someone who then meets a closed door changes nothing
 *   2. approved + active, a join token, and `is_academy`
 *   3. the coaches (setPairCoaches, same trail as "שיבוץ מאמנים") — one or
 *      several since migration 135, all equal; `coachId` is the one-coach form
 *   4. the "you're in" mail, and a push for whoever already has the app
 *
 * `signInEmailChanged: true` in the answer: the account signs in with another address from now on, so a phone already in
 * with the old one has to sign in again. Neither address is in it.
 *
 * An academy coach accepts for themselves; the manager may name any academy coaches.
 * The manager naming nobody: the coaches the card is already paired with (a move-in is
 * paired at invite, members/invite), else the manager themselves only when they are an
 * academy coach — never a caller who coaches nobody (Ofer, a super user whose role is
 * runner, used to get a 400 "not an academy coach" for his own default).
 */
export function acceptCoachIds(
  body: any,
  caller: VerifiedCaller,
  manager: boolean,
  opts: { pairedCoachIds?: string[]; callerIsCoach?: boolean } = {},
): string[] | { error: string; status: number } {
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const asked = Array.isArray(body?.coachIds)
    ? [...new Set((body.coachIds as unknown[]).map(clean).filter(Boolean))]
    : clean(body?.coachId) ? [clean(body?.coachId)] : [];
  if (!manager) {
    if (asked.some((c) => c !== caller.athleteId)) {
      return { error: 'An academy coach accepts trainees for themselves', status: 403 };
    }
    return caller.athleteId ? [caller.athleteId] : [];
  }
  if (asked.length) return asked;
  const paired = (opts.pairedCoachIds ?? []).filter(Boolean);
  if (paired.length) return [...new Set(paired)];
  return opts.callerIsCoach && caller.athleteId ? [caller.athleteId] : [];
}

/**
 * `selfService`: the trainee's own form is running this accept (acceptImported), not a person on
 * staff. It lets in whoever staff chose, but never somebody staff removed since, and only while the
 * account holds `expectedEmail`, the card's address.
 */
export async function acceptAction(id: string, caller: VerifiedCaller, body: any, opts: { selfService?: boolean; expectedEmail?: string | null; mailTo?: (address: string | null) => void } = {}): Promise<Response> {
  const { card } = await readCard(id);
  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!card.athlete_id) {
    return NextResponse.json(
      { error: 'Link this card to the person’s account first — the form creates one', code: 'not-linked' },
      { status: 409 },
    );
  }

  const manager = isAcademyManager(caller);
  const supabase = createServerClient();
  // Who the card is already paired with (a move-in is paired at invite) — the default
  // coaches when the manager names nobody, and the ones a move-in's accept must tell.
  // Not read is an error, before anything is written: the accept replaces the whole set, so with the first coach alone
  // (or nobody) in hand it would take the others off.
  const { data: linked, error: linkedError } = await supabase
    .from('athletes').select('academy_coach_id').eq('id', card.athlete_id).maybeSingle();
  const pairedBefore = linkedError && !isMissingColumn(linkedError) ? null
    : await coachIdsOf(supabase, card.athlete_id, (linked as { academy_coach_id?: string | null } | null)?.academy_coach_id ?? null, { orThrow: true })
      .catch(() => null);
  if (!pairedBefore) return apiError(500, 'Could not read whose trainee this is. Nothing was changed.');
  // The track first (the owner, 2.1.2027): TEAMS has a pack and its coach, ONLINE has a coach. Chosen by whoever runs the academy, as in online/track.
  const track: PlaceTrack | null = body?.track === 'teams' || body?.track === 'online' ? body.track : null;
  if (body?.track != null && !track) return NextResponse.json({ error: "track is 'teams' or 'online'", code: 'bad_request' }, { status: 400 });
  if (track && !manager) return NextResponse.json({ error: 'The academy manager chooses the track', code: 'academy_manager_required' }, { status: 403 });
  if (track && (await u21Among(supabase, [card.athlete_id])).size) {
    return NextResponse.json({ error: 'An under-21 member has no academy track', code: 'u21_member' }, { status: 400 });
  }
  // The pack, before anybody is let in: a wrong one is an answer, not half an acceptance.
  // An app that says nothing of a pack (up to 64) accepts into the one staff set ahead, with its coach.
  const ahead = body?.bandId === undefined && track !== 'online' ? await packSetAhead(supabase, card.athlete_id) : null;
  const askedPack = typeof body?.bandId === 'string' && body.bandId ? body.bandId as string : ahead;
  let pack: { id: string; name: string | null; pace_profile: unknown } | null = null;
  let packCoach: PackCoach | null = null;
  if (askedPack) {
    const { data, error } = await supabase.from('academy_bands').select('id, name, active, pace_profile').eq('id', askedPack).maybeSingle();
    if (error) throw error;
    const row = data as { id: string; name: string | null; active: boolean | null; pace_profile: unknown } | null;
    if (!row || row.active === false) return NextResponse.json({ error: 'There is no such pack in the academy', code: 'pack_invalid' }, { status: 400 });
    pack = row;
    if ((await keptOutOf(supabase, row.id, [card.athlete_id], track ?? undefined)).size) {
      return NextResponse.json({ error: 'A trainee of ONLINE is in no pack: they move to TEAMS first', code: ONLINE_NO_PACK }, { status: 409 });
    }
    const own = packCoachId(row);
    packCoach = (await standingCoaches(supabase, [own])).get(own ?? '') ?? null;
    if (!manager && !ahead && packCoach && packCoach.id !== caller.athleteId) {
      return NextResponse.json({ error: 'This pack is another coach’s', code: 'pack_not_yours' }, { status: 403 });
    }
  }
  // One coach takes the whole pack: in TEAMS nobody in it has another.
  const picked = packCoach ? [packCoach.id] : acceptCoachIds(body, caller, manager, {
    pairedCoachIds: pairedBefore,
    callerIsCoach: hasRole(caller, 'academy_coach'),
  });
  if (!Array.isArray(picked)) return NextResponse.json({ error: picked.error }, { status: picked.status });
  if (!picked.length) return NextResponse.json({ error: 'Pick the coach' }, { status: 400 });
  if (picked.includes(card.athlete_id)) {
    return NextResponse.json({ error: 'A trainee cannot be their own coach' }, { status: 400 });
  }

  const coaches: Array<{ id: string; name: string }> = [];
  for (const cid of picked) {
    const { data: coach, error: coachError } = await supabase
      .from('athletes').select('id, name, role, extra_roles, status, approved').eq('id', cid).eq('coach_id', COACH_ID).maybeSingle();
    if (coachError) throw coachError;
    if (!coach || !canTakeTrainees(coach)) {
      return NextResponse.json({ error: 'That coach is not an academy coach in this club' }, { status: 400 });
    }
    coaches.push({ id: coach.id, name: coach.name });
  }
  const coachId = coaches[0].id;
  const coachName = joinHebrewList(coaches.map((c) => c.name));

  const { data: athlete, error: athleteError } = await supabase
    .from('athletes')
    .select('id, name, email, status, approved, is_academy, invite_token, academy_coach_id')
    .eq('id', card.athlete_id)
    .eq('coach_id', COACH_ID)
    .maybeSingle();
  if (athleteError || !athlete) return NextResponse.json({ error: 'The linked account was not found' }, { status: 404 });

  if (athlete.status === 'removed' && opts.selfService) return accountNotActiveResponse();
  // Before the preview too: the sheet says it when it opens, not after the press.
  const refused = removedAccountRefusal(athlete);
  if (refused) return refused;
  // Somebody already approved (a club member) has an account to open, not one to set up.
  const needsJoin = !athlete.approved;
  const token = needsJoin ? athlete.invite_token || randomBytes(16).toString('hex') : null;
  let to = card.email || athlete.email;
  // The chosen address, when it is not the account's own.
  let newEmail: string | null = null;
  let choice: { cardEmail: string; accountEmail: string } | null = null;
  if (opts.selfService) {
    const want = sameAddress(opts.expectedEmail) || sameAddress(card.email);
    if (want && [athlete.email, card.email || want].some((e) => sameAddress(e) !== want)) return emailMismatchResponse(card.email, athlete.email);
  } else if (needsJoin) {
    const chosen = sameAddress(body?.confirmedEmail);
    const known = [sameAddress(card.email), sameAddress(athlete.email)];
    if (addressesDiffer(card.email, athlete.email)) {
      choice = { cardEmail: known[0], accountEmail: known[1] };
      if (known.includes(chosen)) to = chosen;
      else if (!body?.preview) return emailMismatchResponse(card.email, athlete.email);
      if (chosen === known[0]) newEmail = chosen;
    } else if (chosen && !known.includes(chosen)) return emailChangedResponse();
    // An address is put on somebody's account: never one that carries staff powers, nor on an account that gives more than the caller has.
    if (newEmail && !body?.preview && (await addressCarriesPowers(supabase, newEmail) || await rowGivesMore(supabase, athlete.id, caller))) return privilegedEmailResponse();
  }

  if (body?.preview) {
    const built = card.source === 'existing' && token
      ? academyMoveInEmail({ name: card.name || athlete.name, token })
      : academyAcceptedEmail({ name: card.name || athlete.name, token: token || null, coachName, coachCount: coaches.length });
    return NextResponse.json({ to, ...(choice ? { emailChoice: choice } : {}), ...built });
  }

  // Several coaches need 135. Refused before anything is written, so nobody is
  // let in with one coach of the two the manager picked.
  const several = coaches.length > 1 ? await hasTraineeCoachesTable(supabase, { orThrow: true }).catch(() => null) : true;
  // Not read is not "the table is not there yet": pasting a migration would not help.
  if (several === null) return apiError(500, 'Could not read whose trainee this is. Nothing was changed.');
  if (!several) {
    return NextResponse.json(
      { error: 'Several coaches per trainee need migration 135 — paste it first', code: 'no_schema' },
      { status: 409 },
    );
  }

  // ── CLAIM THE ACCEPT (Q-178) ─────────────────────────────────────────────
  // A double click, or staff accepting while an imported trainee's form comes back
  // (acceptImported), ran two accepts side by side: two accepted / move-in mails, two
  // approval pushes, the coaches told twice — and, with no token on the account yet, two
  // tokens minted, the mailed one possibly not the one saved. accepted_at is the claim: a
  // compare-and-swap on the value read here (null for a first accept, the last stamp for
  // a re-accept), so of two at once only one goes on; the other answers like a replay.
  // Whether this card was accepted before is read here, before the stamp overwrites it.
  const prior = await supabase.from('academy_candidates').select('accepted_at').eq('id', id).maybeSingle();
  const priorAt: string | null | undefined = prior.error
    ? undefined
    : ((prior.data as { accepted_at?: string | null } | null)?.accepted_at ?? null);
  const moveInFirstAccept = card.source === 'existing' && !priorAt;
  const now = new Date().toISOString();
  let claimedStamp = false;
  {
    let q = supabase.from('academy_candidates').update({ accepted_at: now, updated_at: now }).eq('id', id);
    if (priorAt !== undefined) q = priorAt === null ? q.is('accepted_at', null) : q.eq('accepted_at', priorAt);
    const stamp = await q.select('id').maybeSingle();
    if (stamp.error) {
      // No accepted_at column (an old database): unclaimed, exactly as before.
      if (!isMissingColumn(stamp.error)) console.error('Accept: accepted_at failed:', errorCode(stamp.error));
    } else if (!stamp.data) {
      return NextResponse.json({ ok: true, alreadyHandled: true, coachId, coachIds: coaches.map((c) => c.id), coachName, acceptedAt: null, email: null });
    } else {
      claimedStamp = true;
    }
  }
  // Hands the claim back when the account write fails, so the accept can be tried again.
  const unclaim = async () => {
    if (!claimedStamp || priorAt === undefined) return;
    const { error } = await supabase.from('academy_candidates').update({ accepted_at: priorAt }).eq('id', id).eq('accepted_at', now);
    if (error) console.error('Accept: not accepted, and the card still says it was:', id, errorCode(error));
  };

  const updates: Record<string, unknown> = { is_academy: true, ...(pack ? { academy_band_id: pack.id } : track === 'online' ? { academy_band_id: null } : {}),
    ...(track ? { academy_track: trackColumn(track), academy_track_source: 'staff' } : {}) };
  if (needsJoin) {
    Object.assign(updates, {
      approved: true,
      approved_at: new Date().toISOString(),
      approved_by: caller.email || null,
      status: 'active',
      ...BACK_IN,
      invite_token: token,
      ...(newEmail ? { email: newEmail } : {}),
    });
  }
  // Only while the account still holds the address read above: a form sent at the same moment may be changing it.
  const guarded = opts.selfService || needsJoin;
  const put = () => writeDated<{ data: unknown; error: { message?: string } | null }>(updates, (values) => {
    let write = supabase.from('athletes').update(values).eq('id', athlete.id);
    if (guarded && athlete.email) write = write.eq('email', athlete.email);
    if (opts.selfService) write = write.or(NOT_REMOVED);
    return guarded ? write.select('id, status') : write;
    // One that throws hands the claim back too.
  }).catch((err: unknown) => ({ data: null, error: { message: err instanceof Error ? err.message : 'threw' } }));
  let { data: written, error: updateError } = await put();
  // Who chose it is a later column (migration 420): the track is saved without it too.
  if (updateError && isMissingColumn(updateError, 'academy_track_source')) {
    delete updates.academy_track_source;
    ({ data: written, error: updateError } = await put());
  }
  if (!updateError && opts.selfService && wroteNothing(written)) {
    await unclaim();
    return accountNotActiveResponse();
  }
  if (!updateError && guarded && wroteNothing(written)) {
    await unclaim();
    const { data: now } = await supabase.from('athletes').select('email').eq('id', athlete.id).maybeSingle();
    const email = (now as { email?: string | null } | null)?.email;
    return addressesDiffer(card.email, email) ? emailMismatchResponse(card.email, email) : emailChangedResponse();
  }
  if (updateError) {
    console.error('Accept: athlete update failed:', errorCode(updateError));
    await unclaim();
    if (newEmail && (updateError as { code?: string }).code === '23505') return emailInUseResponse();
    return NextResponse.json({ error: 'Failed to accept' }, { status: 500 });
  }

  // After the write: an address that was refused is not let through.
  let released = false;
  try {
    released = (await releaseFromMaintenance({ id: athlete.id, email: newEmail || athlete.email })).released;
  } catch (err) {
    console.error('Accept: failed to release from maintenance:', errorCode(err));
  }

  if (choice && to !== choice.cardEmail) {
    const { error: cardError } = await supabase.from('academy_candidates').update({ email: to }).eq('id', id);
    if (cardError) console.error('Accept: the chosen address is not on the card:', id, errorCode(cardError));
  }

  // The card says the same track, in the form's own words (place.ts). The account's column is the one that decides from here.
  if (track) try {
    const { data: form } = await supabase.from('academy_candidates').select('intake').eq('id', id).maybeSingle();
    const intake = withPlace((form as { intake?: unknown } | null)?.intake ?? null, { track }, { at: now, by: caller.athleteId ?? null });
    const { error } = await supabase.from('academy_candidates').update({ intake }).eq('id', id);
    if (error) throw error;
  } catch (err) {
    console.error('Accept: the chosen track is not on the card:', errorCode(err));
  }

  // What the academy form already said — birth date, height, weight, gender, the sizes —
  // onto the account, where it is still empty, so the app's setup does not ask it again
  // (sign-up E2E 2026-10-27: a new trainee was asked all of it a second time). Best effort:
  // a column a database lacks (or an odd answer) costs only that detail.
  try {
    const { data: form } = await supabase.from('academy_candidates').select('intake').eq('id', id).maybeSingle();
    const fromForm = importProfileColumns(((form as { intake?: Record<string, unknown> | null } | null)?.intake) ?? null);
    const cols = Object.keys(fromForm);
    if (cols.length) {
      const { data: now } = await supabase.from('athletes').select(cols.join(', ')).eq('id', athlete.id).maybeSingle();
      const empty = Object.fromEntries(Object.entries(fromForm).filter(([k]) => (now as Record<string, unknown> | null)?.[k] == null));
      if (Object.keys(empty).length) await supabase.from('athletes').update(empty).eq('id', athlete.id);
    }
  } catch (err) {
    console.error('Accept: carrying the form details failed:', errorCode(err));
  }

  // No pack was said (an older app): the level staff chose on the card (place.ts) is the trainee's level from now on. What the person
  // only asked for is not.
  if (body?.bandId === undefined && track !== 'online') try {
    const { data: placed } = await supabase.from('academy_candidates').select('intake').eq('id', id).maybeSingle();
    const level = staffLevelOf((placed as { intake?: unknown } | null)?.intake);
    if (level !== null && !isClubNumber(level)) {
      const { data: band } = await supabase.from('academy_bands').select('id').eq('band_number', level).eq('active', true).maybeSingle();
      if (band && !(await onlineOf(supabase, [athlete.id])).size) await supabase.from('athletes').update({ academy_band_id: (band as { id: string }).id }).eq('id', athlete.id).is('academy_band_id', null);
    }
  } catch (err) {
    console.error('Accept: the chosen level is not on the account:', errorCode(err));
  }

  // The academy join date, as every other door into the academy stamps it. Without
  // it a funnel trainee had no "since" on the members tab, and once removed was
  // findable in "עזבו" only through the coach history.
  await applyAcademyMembership(supabase, athlete.id, true);

  // Any club request this person also left open is answered by this acceptance; the
  // academy's own mail below is the one they get (lib/onboarding/approval-sync).
  if (needsJoin) {
    await syncApprovedJoiner({ athleteId: athlete.id, approverEmail: caller.email || null, approverIsSuperUser: false, noEmail: true });
  }

  // The whole set, through the one write every "שיבוץ מאמנים" door uses.
  // Not read: the set is written, never taken as already right.
  const stored = await coachIdsOf(supabase, athlete.id, athlete.academy_coach_id ?? null, { orThrow: true }).catch(() => null);
  const before = stored ?? pairedBefore;
  const coachIds = coaches.map((c) => c.id);
  const paired = !!stored && before.length === coachIds.length && coachIds.every((c) => before.includes(c)) && before[0] === coachId
    ? true
    : (await setPairCoaches(athlete.id, coachIds, 'accepted from the funnel')).ok;

  // The first coach chosen for a pack that has none: theirs from now on, when the manager said so.
  if (pack && !packCoach && manager && track !== 'online' && body?.keepCoach === true) {
    await setPackCoach(supabase, caller, pack.id, { coachId, from: packCoachId(pack) })
      .catch((err: unknown) => console.error('Accept: the pack has no coach still:', errorCode(err)));
  }

  opts.mailTo?.(to);
  // After the account was let in and its details were filled in: the link asks for both.
  const appLink = needsJoin ? await approvedAppLink(supabase as never, athlete.id) : undefined;
  const { gender } = await mailPerson(supabase as never, athlete.id);
  const [email] = await Promise.all([
    to
      // Somebody who already trains with us is not "accepted" — the academy is moving them in.
      ? (card.source === 'existing' && token
        ? notifyAcademyMoveIn({ email: to, name: card.name || athlete.name, token, appLink, gender, athleteId: athlete.id, candidateId: id })
        : notifyAcademyAccepted({ email: to, name: card.name || athlete.name, token, appLink, gender, coachName, coachCount: coaches.length, athleteId: athlete.id, candidateId: id }))
      : Promise.resolve(null),
    notifyAthlete({
      athleteId: athlete.id,
      kind: 'approval',
      copy: (locale) => academyApprovalCopy(locale, { name: athlete.name }),
      url: '/dashboard',
      tag: 'approval',
    }).catch((err: unknown) => console.error('Accept: push failed:', errorCode(err))),
    // The coach(es) picked here are told they have a new trainee (launch BL8), as the members
    // tab's "שיבוץ מאמנים" tells them — the manager herself excepted. A coach already paired
    // was told at pairing — EXCEPT on a move-in (source 'existing'): it is paired at invite,
    // silently, so accept is where its coaches get the "טופס התאמה" heads-up, once (a card
    // accepted before is not told again).
    // A pairing that was not saved is told to the manager (`paired: false`), not to a coach who could not open the trainee.
    ...coaches.filter((c) => c.id !== caller.athleteId && (paired || before.includes(c.id)) && (!before.includes(c.id) || moveInFirstAccept || (needsJoin && !!ahead))).map((c) => notifyAthlete({
      athleteId: c.id,
      kind: 'academy_trainee_assigned',
      actorAthleteId: caller.athleteId,
      // Not in the app yet: a heads-up (the start comes when they first sign in, loop-notify
      // notifyTraineeJoined). Already in it (a club member joining): the plan can start now.
      copy: (locale) => needsJoin
        ? academyTraineeComingCopy(locale, { name: card.name || athlete.name })
        : academyTraineesAssignedCopy(locale, { names: [card.name || athlete.name] }),
      // Their card, where the plan is built — not the whole list; for somebody not in the app
      // yet, open on the coach's "טופס התאמה" (TraineeSetup).
      url: needsJoin ? academySetupUrl(athlete.id) : academyThreadUrl({ recipientIsStaff: true, traineeId: athlete.id }),
      tag: `academy-trainee-${athlete.id}`,
    }).catch((err: unknown) => console.error('Accept: coach push failed:', errorCode(err)))),
  ]);

  return NextResponse.json({ ok: true, coachId, coachIds, coachName, packName: pack?.name ?? null, ...(track ? { track } : {}), paired, released, acceptedAt: now, email, ...(newEmail ? { signInEmailChanged: true } : {}) });
}
