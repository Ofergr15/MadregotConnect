import { bandMeaning, isClubNumber, type BandPaceProfile } from './bands';
import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { carryAppleSubToAthlete } from '@/lib/auth/apple-signup';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { errorCode } from '@/lib/errors/swallowed';
import { copySignupGender } from '@/lib/join/copy-gender';
import { cleanIntake } from '@/lib/join/intake';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { placeholderNameFromEmail } from '@/lib/signup';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { acceptAction } from './admit-server';
import { canTakeTrainees, type CoachCandidateRow } from './coaches';
import { isInjuredBand } from './injured-band';
import { academyPackGoal } from './recommend-place';
import { packCoachId, setPackCoach } from './pack-coach';
import { GROUP_OF, withPlace } from './place';
import { u21Among } from './u21';

/**
 * Somebody asked for the club (packs 1-3) and staff put them in the academy instead, in one step (Ofer, 2027-01-02).
 *
 * The request is closed, an academy account and card are opened in their name, and the card is accepted through the one
 * accept every academy applicant goes through (acceptAction): the coaches, the academy's own mail, the coach's message.
 * They get NO club pack, so the club's week never reaches them. A step that fails puts everything back and the request waits again.
 */
type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

const no = (status: number, code: string, message: string) => NextResponse.json({ error: code, code, message }, { status });

interface Band { id: string; name: string | null; band_number: number | null; active: boolean | null; goal?: string | null; pace_profile?: unknown }
interface Account {
  id: string; email: string | null; approved: boolean | null; status: string | null; role: string | null; invite_token: string | null;
  is_academy: boolean | null; onboarding_status: string | null; group_id: string | null; academy_band_id: string | null;
}
const ACCOUNT = 'id, email, approved, status, role, invite_token, is_academy, onboarding_status, group_id, academy_band_id';
interface Card { id: string; athlete_id: string | null; accepted_at: string | null; archived_at: string | null; archived_reason: string | null; intake: Row | null }
const CARD = 'id, athlete_id, accepted_at, archived_at, archived_reason, intake';

/** `coachId`: the pack's own coach (pack-coach), only while they coach in the academy. */
export interface AcademyPlace { id: string; n: number; name: string; purpose: string | null; coachId?: string; injured?: true; /** The marathon time it is for, when its name or its line says one; `fromSec` when it is a range. */ goalSec?: number; fromSec?: number }

/** What the person can be given: the academy's coaches and its packs, 5 to 9 and the ones staff opened. */
export async function academyPlaces(): Promise<{ coaches: Array<{ id: string; name: string }>; packs: AcademyPlace[] }> {
  const db = createServerClient();
  const [people, bands] = await Promise.all([
    fetchAllRows<CoachCandidateRow & { name: string | null }>((from, to) => db.from('athletes').select('id, name, role, extra_roles, status, approved').eq('coach_id', COACH_ID)
      .order('name').order('id').range(from, to) as never),
    db.from('academy_bands').select('id, name, band_number, active, goal, pace_profile').order('band_number'),
  ]);
  if (bands.error) throw bands.error;
  const coaches = people.filter(canTakeTrainees).map((c) => ({ id: c.id, name: c.name ?? '' }));
  const goal = (b: Band) => {
    const profile = b.pace_profile as BandPaceProfile | null;
    return academyPackGoal({ name: b.name, purpose: bandMeaning({ goal: b.goal, paceProfile: profile }), marathonGoal: profile?.marathonGoal }) ?? {};
  };
  const own = (b: Band) => { const id = packCoachId(b); return id && coaches.some((c) => c.id === id) ? { coachId: id } : {}; };
  return {
    coaches,
    packs: ((bands.data ?? []) as Band[]).filter((b) => b.active !== false && b.band_number != null && !isClubNumber(b.band_number)).map((b) => ({ id: b.id, n: b.band_number!, name: b.name ?? '', purpose: bandMeaning({ goal: b.goal, paceProfile: b.pace_profile as BandPaceProfile | null }), ...own(b), ...(isInjuredBand(b) ? { injured: true as const } : {}), ...goal(b) })),
  };
}

export async function requestToAcademy(body: { id?: unknown; coachIds?: unknown; bandId?: unknown; keepCoach?: unknown; track?: unknown; shownEmail?: unknown }, caller: VerifiedCaller): Promise<Response> {
  const id = typeof body?.id === 'string' ? body.id : '';
  let coachIds = Array.isArray(body?.coachIds) ? [...new Set(body.coachIds.filter((c): c is string => typeof c === 'string' && !!c))] : [];
  const bandId = typeof body?.bandId === 'string' && body.bandId ? body.bandId : null;
  if (!id) return no(400, 'bad_request', 'חסרה בקשה.');

  const places = await academyPlaces();
  const pack = bandId ? places.packs.find((p) => p.id === bandId) : null;
  // The track is asked first: ONLINE has a coach of their own, TEAMS the pack's.
  const track = body?.track === 'teams' || body?.track === 'online' ? body.track : undefined;
  if (body?.track != null && !track) return no(400, 'bad_request', 'המסלול הוא TEAMS או ONLINE.');
  if (track === 'online' && bandId) return no(409, 'online_no_pack', 'מי שבמסלול ONLINE לא נכנס לדבוקה.');
  // The pack's own coach, whoever was named: one coach takes the whole pack.
  if (pack?.coachId) coachIds = [pack.coachId];
  if (!coachIds.length) return no(400, 'coach_required', 'צריך לבחור מאמן לפני ההכנסה לאקדמיה.');
  if (coachIds.some((c) => !places.coaches.some((p) => p.id === c))) return no(400, 'coach_invalid', 'המאמן שנבחר לא נמצא באקדמיה.');
  if (bandId && !pack) return no(400, 'pack_invalid', 'הדבוקה שנבחרה לא נמצאה.');

  const db = createServerClient();
  const { data: found, error: readError } = await db.from('signup_requests')
    .select('id, email, status, athlete_id, full_name, phone, intake, invite_token').eq('id', id).maybeSingle();
  if (readError) throw readError;
  const req = found as { id: string; email: string; status: string; athlete_id: string | null; full_name: string | null; phone: string | null; intake: unknown; invite_token: string | null } | null;
  if (!req) return no(404, 'not_found', 'הבקשה לא נמצאה.');
  if (req.status !== 'pending') return NextResponse.json({ ok: true, alreadyHandled: req.status });
  const changed = () => no(409, 'request-changed', 'הפרטים בבקשה השתנו עכשיו. כדאי לרענן ולבדוק אותה שוב.');
  if (typeof body.shownEmail === 'string' && body.shownEmail && body.shownEmail !== req.email) return changed();

  // ── Who they already are here ──
  const at = await rowsAtAddress<Account>(db.from('athletes').select(ACCOUNT).eq('coach_id', COACH_ID), 'email', req.email);
  if (at.error) throw at.error;
  let account: Account | null = at.data[0] ?? null;
  if (req.athlete_id && account?.id !== req.athlete_id) {
    const { data, error } = await db.from('athletes').select(ACCOUNT).eq('id', req.athlete_id).maybeSingle();
    if (error) throw error;
    account = (data as unknown as Account) ?? account;
  }
  if (account?.status === 'removed') return no(409, 'removed', 'האדם הזה הוסר בעבר. קודם מחזירים אותו, ואז מעבירים לאקדמיה.');
  if (account?.approved) return no(409, 'has_account', 'האדם הזה כבר במועדון. מעבירים אותו לאקדמיה ממסך האנשים של האקדמיה.');
  if (account && (await u21Among(db, [account.id])).size) return no(400, 'u21_member', 'מי שבמסלול עד גיל 21 לא עובר לאקדמיה מכאן.');
  if (account && await rowGivesMore(db, account.id, caller)) return no(403, 'protected', 'רק מנהל יכול להכניס את החשבון הזה.');

  // ── Claim the request: of two approvers at once only one goes on, as in registrations/approve ──
  const now = new Date().toISOString();
  const token = account?.invite_token || randomBytes(16).toString('hex');
  const { data: claimed, error: claimError } = await db.from('signup_requests')
    .update({ status: 'approved', approved_at: now, approved_by: caller.email || null, invite_token: token })
    .eq('id', id).eq('status', 'pending').eq('email', req.email).select('id').maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) {
    const { data } = await db.from('signup_requests').select('status').eq('id', id).maybeSingle();
    const status = (data as { status?: string } | null)?.status;
    return status === 'pending' ? changed() : NextResponse.json({ ok: true, alreadyHandled: status ?? 'approved' });
  }

  const undo: Array<() => PromiseLike<{ error: unknown }>> = [
    () => db.from('signup_requests').update({ status: 'pending', approved_at: null, approved_by: null, invite_token: req.invite_token, athlete_id: req.athlete_id })
      .eq('id', id).eq('status', 'approved').eq('invite_token', token),
  ];
  let opened: string | null = null;
  const putBack = async () => {
    // Let in already, and only a later step failed: they are inside, so the request stays closed.
    if (opened) {
      const { data } = await db.from('athletes').select('approved').eq('id', opened).maybeSingle();
      if ((data as { approved?: boolean | null } | null)?.approved) return;
    }
    for (const step of undo.reverse()) {
      const { error } = await step();
      if (error) console.error('to-academy: not put back:', errorCode(error));
    }
  };

  try {
    const athleteId = await openAccount(db, { req, account, token, bandId, undo });
    if (!athleteId) { await putBack(); return changed(); }
    opened = athleteId;
    // Before the accept: the mail asks by the account's own request how old they are, and whether they get the iPhone app.
    // An account that was here before the request is not the sender's to open from the waiting page: they sign in by code.
    const { error: linkError } = await db.from('signup_requests')
      .update({ athlete_id: athleteId, ...(account ? { status_grant_used_at: now } : {}) }).eq('id', id);
    if (linkError) throw linkError;
    await carryAppleSubToAthlete(db, id, athleteId);
    if (!account) await copySignupGender(db, id, athleteId);

    const cardId = await openCard(db, { req, athleteId, pack: pack ?? null, by: caller.athleteId ?? null, now, undo });
    const accepted = await acceptAction(cardId, caller, { coachIds, ...(track ? { track } : {}), confirmedEmail: isSyntheticAuthEmail(req.email) ? undefined : req.email });
    if (!accepted.ok) { await putBack(); return accepted; }
    // The first coach of a pack that has none, when they said so: theirs from now on.
    if (body?.keepCoach === true && pack && !pack.coachId && coachIds.length === 1) {
      await setPackCoach(db, caller, pack.id, { coachId: coachIds[0], from: null }).catch((err: unknown) => console.error('to-academy: the pack has no coach still:', errorCode(err)));
    }
    const said = await accepted.json() as { coachName?: string; paired?: boolean; email?: { ok?: boolean } | null };
    return NextResponse.json({
      ok: true, status: 'approved', athleteId, coachName: said.coachName ?? null, paired: said.paired !== false,
      packName: pack?.name ?? null, emailed: said.email?.ok === true,
    });
  } catch (err) {
    await putBack();
    throw err;
  }
}

/** The academy account of an applicant, as the academy's own form opens it. Null = somebody else opened or changed it meanwhile. */
export async function openAccount(db: Db, p: {
  req: { email: string; full_name: string | null; phone: string | null }; account: Account | null; token: string; bandId: string | null;
  undo: Array<() => PromiseLike<{ error: unknown }>>;
}): Promise<string | null> {
  const { req, account } = p;
  const academy: Row = { is_academy: true, onboarding_status: 'academy_pending', invite_token: p.token, group_id: null, academy_band_id: p.bandId };
  if (account) {
    const was: Row = {
      is_academy: account.is_academy, onboarding_status: account.onboarding_status, invite_token: account.invite_token,
      group_id: account.group_id, academy_band_id: account.academy_band_id, role: account.role,
    };
    const { data, error } = await db.from('athletes')
      .update({ ...academy, ...(!account.role || account.role === 'runner' ? { role: 'academy_user' } : {}) })
      .eq('id', account.id).not('approved', 'is', true).select('id');
    if (error) throw error;
    if (!data?.length) return null;
    p.undo.push(() => db.from('athletes').update(was).eq('id', account.id).not('approved', 'is', true));
    return account.id;
  }
  const typed = (req.full_name ?? '').trim();
  const { data, error } = await db.from('athletes').insert({
    coach_id: COACH_ID, email: req.email, phone: req.phone?.trim() || null, status: 'invited', approved: false, role: 'academy_user',
    name: typed && nameProblem(typed) === null ? normalizeDisplayName(typed) : placeholderNameFromEmail(req.email), ...academy,
  }).select('id').single();
  if (error?.code === '23505') return null;
  if (error) throw error;
  const athleteId = (data as { id: string }).id;
  // Only the row this call opened, and only while nobody let it in.
  p.undo.push(() => db.from('athletes').delete().eq('id', athleteId).eq('invite_token', p.token).not('approved', 'is', true));
  return athleteId;
}

/** Their card on the academy's board: the one they have, or a new one with what they answered in the club's form. */
async function openCard(db: Db, p: {
  req: { email: string; full_name: string | null; phone: string | null; intake: unknown }; athleteId: string;
  pack: { n: number } | null; by: string | null; now: string; undo: Array<() => PromiseLike<{ error: unknown }>>;
}): Promise<string> {
  const level = p.pack && GROUP_OF.has(p.pack.n) ? p.pack.n : undefined;
  const placed = (intake: unknown) => (level === undefined ? (intake as Row | null) : withPlace(intake, { level }, { at: p.now, by: p.by }));
  const mine = await db.from('academy_candidates').select(CARD).eq('athlete_id', p.athleteId).maybeSingle();
  if (mine.error) throw mine.error;
  let card = mine.data as unknown as Card | null;
  if (!card) {
    const at = await rowsAtAddress<Card & { email: string }>(db.from('academy_candidates').select(`${CARD}, email`).is('athlete_id', null), 'email', p.req.email);
    if (at.error) throw at.error;
    card = at.data[0] ?? null;
  }
  if (card) {
    const old = card;
    // The note of a move to the club ends here: they came back.
    const { movedToClub: _m, movedBy: _b, ...rest } = old.intake ?? {};
    const { error } = await db.from('academy_candidates').update({
      athlete_id: p.athleteId, email: p.req.email, archived_at: null, archived_reason: null, updated_at: p.now, intake: placed(Object.keys(rest).length ? rest : null),
    }).eq('id', old.id);
    if (error) throw error;
    p.undo.push(() => db.from('academy_candidates').update({
      athlete_id: old.athlete_id, archived_at: old.archived_at, archived_reason: old.archived_reason, intake: old.intake,
    }).eq('id', old.id));
    return old.id;
  }
  const { data, error } = await db.from('academy_candidates').insert({
    name: p.req.full_name?.trim() || placeholderNameFromEmail(p.req.email), email: p.req.email, phone: p.req.phone?.trim() || null,
    source: 'club', athlete_id: p.athleteId, intake: placed(cleanIntake(p.req.intake)),
  }).select('id').single();
  if (error) throw error;
  const cardId = (data as { id: string }).id;
  p.undo.push(() => db.from('academy_candidates').delete().eq('id', cardId).is('accepted_at', null));
  return cardId;
}
