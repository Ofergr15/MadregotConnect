import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { errorCode } from '@/lib/errors/swallowed';
import { cleanIntake } from '@/lib/join/intake';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { parsePlace, trackColumn, withPlace } from './place';
import { u21Among } from './u21';

/**
 * Two actions of PATCH /api/academy/candidates, both for the academy manager and admins (the route's own gate) and only
 * while the applicant waits. After the acceptance the track and the level are the trainee's (online/track, the bands).
 * Neither sends a mail or a notification. Contract: docs/native-contracts/academy-applicant-place.md.
 */
type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

/** `signup_requests.source` of a request this opened, so only such a one is ever taken back. */
export const MOVED_SOURCE = 'academy-move';
/** Staff read it on the archived card as it is. */
export const MOVED_REASON = 'עבר למועדון';

const no = (status: number, code: string, error: string) => NextResponse.json({ error, code }, { status });
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

interface Card {
  id: string; name: string | null; email: string | null; phone: string | null; athlete_id: string | null;
  accepted_at: string | null; archived_at: string | null; archived_reason: string | null; intake: Row | null;
}
interface Account { id: string; email: string | null; approved: boolean | null; status: string | null; role: string | null; is_academy: boolean | null; onboarding_status: string | null; academy_intake: Row | null }

async function readCard(db: Db, id: string): Promise<Card | Response> {
  const { data, error } = await db.from('academy_candidates')
    .select('id, name, email, phone, athlete_id, accepted_at, archived_at, archived_reason, intake').eq('id', id).maybeSingle();
  if (error && isMissingColumn(error)) return no(409, 'no_schema', 'Migrations 126 and 128 are needed');
  if (error) throw error;
  return data ? (data as unknown as Card) : no(404, 'not_found', 'Not found');
}

async function readAccount(db: Db, id: string | null): Promise<Account | null> {
  if (!id) return null;
  const { data, error } = await db.from('athletes')
    .select('id, email, approved, status, role, is_academy, onboarding_status, academy_intake').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  return (data as unknown as Account) ?? null;
}

/** The account the academy's form opened, which nobody let in yet: the only kind written here. */
const waitsForAcademy = (a: Account | null): a is Account =>
  !!a && a.approved !== true && a.status !== 'removed' && a.is_academy === true && a.onboarding_status === 'academy_pending';

/** `{ action: 'place', track?: 'teams' | 'online' | null, level?: 4…9 | null }` → `{ ok, intake }` */
export async function placeAction(id: string, caller: VerifiedCaller, body: { track?: unknown; level?: unknown }): Promise<Response> {
  const change = parsePlace(body);
  if (!change) return no(400, 'bad_request', "track is 'teams', 'online' or null, level is 4 to 9 or null");
  const db = createServerClient();
  const card = await readCard(db, id);
  if (card instanceof Response) return card;
  if (card.accepted_at) return no(409, 'accepted', 'Already accepted');
  if (card.archived_at) return no(409, 'archived', 'The card is archived');
  const account = await readAccount(db, card.athlete_id);
  if (card.athlete_id && change.track !== undefined && (await u21Among(db, [card.athlete_id])).has(card.athlete_id)) {
    return no(400, 'u21_member', 'An under-21 member has no academy track');
  }

  const who = { at: new Date().toISOString(), by: caller.athleteId ?? null };
  // A card with no answers of its own shows the account's (the route's cardDetails): the choice must not hide the rest.
  const intake = withPlace(card.intake ?? account?.academy_intake ?? null, change, who);
  const { data: written, error } = await db.from('academy_candidates').update({ intake, updated_at: who.at })
    .eq('id', id).is('accepted_at', null).is('archived_at', null).select('id');
  if (error) throw error;
  if (!written?.length) return no(409, 'changed', 'The card changed meanwhile');

  if (waitsForAcademy(account)) {
    // The accept copies the card's answers only onto an account with none, so the account says the same from now on.
    const values: Row = { academy_intake: withPlace(account.academy_intake ?? card.intake, change, who) };
    const put = (v: Row) => db.from('athletes').update(v).eq('id', account.id).or('approved.is.null,approved.eq.false');
    const track = change.track === undefined ? {} : {
      academy_track: change.track && trackColumn(change.track), academy_track_source: change.track ? 'staff' : null,
      // ONLINE is in no pack.
      ...(change.track === 'online' ? { academy_band_id: null } : {}),
    };
    let { error: accountError } = await put({ ...values, ...track });
    if (accountError && isMissingColumn(accountError)) ({ error: accountError } = await put(values));
    if (accountError) {
      // Back as it was: one of the two saying something else is worse than "not saved".
      const { error: backError } = await db.from('academy_candidates').update({ intake: card.intake }).eq('id', id);
      if (backError) console.error('place: the card kept a choice the account has not:', errorCode(backError));
      throw accountError;
    }
  }
  return NextResponse.json({ ok: true, intake });
}

interface Moved { requestId: string; opened: boolean; account: { role: string | null } | null }
const movedOf = (card: Card): Moved | null => {
  const m = card.intake?.movedToClub;
  return m && typeof m === 'object' ? (m as Moved) : null;
};

/**
 * `{ action: 'to_club' }` → `{ ok, requestId }`. The applicant leaves the academy's board and waits for the club: one open club
 * request in their name, and the card in the archive. They are let in, and given a pack, by the club's approval as always.
 */
export async function toClubAction(id: string, caller: VerifiedCaller): Promise<Response> {
  const db = createServerClient();
  const card = await readCard(db, id);
  if (card instanceof Response) return card;
  if (card.accepted_at) return no(409, 'accepted', 'Already accepted');
  if (card.archived_at) return no(409, 'archived', 'The card is archived');
  const account = await readAccount(db, card.athlete_id);
  const email = (str(account?.email) ?? str(card.email))?.toLowerCase() ?? null;
  if (!email || isSyntheticAuthEmail(email)) return no(400, 'no_email', 'The club request needs an email address');

  const at = await rowsAtAddress<{ id: string; approved: boolean | null; status: string | null; email: string }>(
    db.from('athletes').select('id, approved, status, email'), 'email', email);
  if (at.error) throw at.error;
  if ([account, ...at.data].some((a) => a && (a.approved === true || a.status === 'removed'))) {
    return no(409, 'has_account', 'This person already has an account in the club');
  }
  const ids = [...new Set([account?.id, ...at.data.map((a) => a.id)].filter((x): x is string => !!x))];
  if (ids.length && (await u21Among(db, ids)).size) return no(400, 'u21_member', 'An under-21 member is not moved here');

  const now = new Date().toISOString();
  const open = async () => {
    const { data, error } = await db.from('signup_requests').select('id').eq('email', email).eq('status', 'pending').maybeSingle();
    if (error) throw error;
    return (data as { id: string } | null)?.id ?? null;
  };
  let requestId = await open();
  let opened = false;
  if (!requestId) {
    const base: Row = { email, status: 'pending', source: MOVED_SOURCE, group_id: null, athlete_id: account?.id ?? null };
    const answers = cleanIntake(card.intake);
    const { data, error } = await db.from('signup_requests')
      .insert({ ...base, full_name: str(card.name), phone: str(card.phone), ...(answers ? { intake: answers } : {}) }).select('id').single();
    // Their own form came in at this moment: that request is the one.
    if (error && error.code !== '23505') throw error;
    requestId = error ? await open() : (data as { id: string }).id;
    opened = !error;
    if (!requestId) return no(409, 'changed', 'The request changed meanwhile');
  }
  const takeBack = async () => { if (opened) await dropRequest(db, requestId!); };

  const mine = waitsForAcademy(account) ? account : null;
  const movedToClub: Moved = { requestId, opened, account: mine ? { role: mine.role } : null };
  const { data: closed, error: cardError } = await db.from('academy_candidates').update({
    archived_at: now, archived_reason: MOVED_REASON, updated_at: now, intake: { ...(card.intake ?? {}), movedToClub, movedBy: caller.athleteId ?? null },
  }).eq('id', id).is('accepted_at', null).is('archived_at', null).select('id');
  if (cardError || !closed?.length) {
    await takeBack();
    if (cardError) throw cardError;
    return no(409, 'changed', 'The card changed meanwhile');
  }
  if (mine) {
    // Without this the club's approval would let them in as an academy trainee.
    const { error } = await db.from('athletes').update({
      is_academy: false, onboarding_status: 'pending', ...(mine.role === 'academy_user' ? { role: 'runner' } : {}),
    }).eq('id', mine.id).or('approved.is.null,approved.eq.false');
    if (error) {
      const { error: backError } = await db.from('academy_candidates').update({ archived_at: null, archived_reason: null, intake: card.intake }).eq('id', id);
      if (backError) console.error('to_club: the card stayed archived:', errorCode(backError));
      await takeBack();
      throw error;
    }
  }
  return NextResponse.json({ ok: true, requestId });
}

/** True when no open request of ours is left. A decided one stays, and so does one the person sent. */
async function dropRequest(db: Db, requestId: string): Promise<boolean> {
  const { data, error } = await db.from('signup_requests').delete().eq('id', requestId).eq('source', MOVED_SOURCE).eq('status', 'pending').select('id');
  if (error) console.error('to_club: the club request stayed open:', errorCode(error));
  return !error && !!data?.length;
}

/** `{ action: 'from_club' }` → `{ ok }`. The way back of `to_club`, while the club has not decided. */
export async function fromClubAction(id: string): Promise<Response> {
  const db = createServerClient();
  const card = await readCard(db, id);
  if (card instanceof Response) return card;
  const moved = movedOf(card);
  if (!card.archived_at || card.archived_reason !== MOVED_REASON || !moved) return no(409, 'not_moved', 'The card was not moved to the club');
  const { data: request, error } = await db.from('signup_requests').select('status').eq('id', moved.requestId).maybeSingle();
  if (error) throw error;
  if (request && (request as { status: string }).status !== 'pending') return no(409, 'decided', 'The club already decided');
  // The request goes first: once it is gone nobody can approve it into the club while the card comes back.
  if (request && moved.opened && !(await dropRequest(db, moved.requestId))) return no(409, 'decided', 'The club already decided');

  if (moved.account && card.athlete_id) {
    const { error: accountError } = await db.from('athletes').update({ is_academy: true, onboarding_status: 'academy_pending', role: moved.account.role })
      .eq('id', card.athlete_id).eq('onboarding_status', 'pending').or('approved.is.null,approved.eq.false');
    if (accountError) throw accountError;
  }
  const { movedToClub: _m, movedBy: _b, ...rest } = card.intake ?? {};
  const { error: cardError } = await db.from('academy_candidates').update({
    archived_at: null, archived_reason: null, updated_at: new Date().toISOString(), intake: Object.keys(rest).length ? rest : null,
  }).eq('id', id);
  if (cardError) throw cardError;
  return NextResponse.json({ ok: true });
}
