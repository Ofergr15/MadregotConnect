import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { rowGivesMore } from '@/lib/auth/row-powers';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { openAccount } from './from-request';
import { suggestAthleteLinks } from './link';
import { linkCard } from './link-card';
import { toClubAction } from './place-server';
import { u21Among } from './u21';

/**
 * One person, two lists (Ofer, 2.1.2027): somebody signed up for the club and for the academy, and was let into a club
 * pack by an approver who saw only the first. Every approval into the club asks here first, and whoever approves says
 * where they belong: `place: 'club'` or `place: 'academy'`. Contract: docs/native-contracts/approve-also-academy.md.
 */
type Db = ReturnType<typeof createServerClient>;
type Who = { athleteId?: string | null; requestId?: string | null };
interface Card { id: string; name: string | null; email: string | null; phone: string | null; source: string | null; athlete_id: string | null; created_at: string | null }
/** `from`: they sent the academy's form, or are only in the academy's own file. `sure`: the same mail or phone, not only the name. */
export interface AcademyWait { cardId: string; name: string; since: string | null; from: 'form' | 'file'; sure: boolean }

const plain = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

interface Person { name: string | null; phone: string | null; emails: string[] }

async function readPerson(db: Db, who: Who): Promise<Person> {
  const names: Array<string | null | undefined> = [];
  const phones: Array<string | null | undefined> = [];
  const emails: Array<string | null | undefined> = [];
  const ask = async (table: 'athletes' | 'signup_requests', full: string, less: string, column: string, value: string) => {
    let res = await db.from(table).select(full).eq(column, value).limit(5);
    if (res.error && isSchemaMissing(res.error)) res = await db.from(table).select(less).eq(column, value).limit(5);
    if (res.error) throw res.error;
    for (const r of (res.data ?? []) as unknown as Array<Record<string, string | null>>) {
      names.push(r.full_name ?? r.name); phones.push(r.phone); emails.push(r.email, r.notify_email);
    }
  };
  if (who.requestId) await ask('signup_requests', 'email, full_name, phone, notify_email', 'email', 'id', who.requestId);
  if (who.athleteId) {
    await ask('athletes', 'name, email, phone', 'name, email', 'id', who.athleteId);
    await ask('signup_requests', 'email, full_name, phone, notify_email', 'email', 'athlete_id', who.athleteId);
  }
  return {
    name: names.find((n) => n?.trim()) ?? null, phone: phones.find((p) => p?.trim()) ?? null,
    emails: [...new Set(emails.map((e) => plain(e)).filter((e) => e && !isSyntheticAuthEmail(e)))],
  };
}

/** The academy's open card of this person, if there is one. A failed read throws: "not read" is not "nobody waits". */
export async function academyWait(db: Db, who: Who): Promise<AcademyWait | null> {
  let cards: Card[];
  try {
    cards = await fetchAllRows<Card>((from, to) => db.from('academy_candidates')
      .select('id, name, email, phone, source, athlete_id, created_at').is('archived_at', null).is('accepted_at', null)
      .order('id').range(from, to) as never);
  } catch (err) {
    if (isSchemaMissing(err as never)) return null; // no funnel in this database
    throw err;
  }
  if (!cards.length) return null;
  const person = await readPerson(db, who);
  const found = cards.flatMap((card) => {
    if (card.athlete_id && card.athlete_id === who.athleteId) return [{ card, sure: true }];
    if (card.email && person.emails.includes(plain(card.email))) return [{ card, sure: true }];
    if (plain(person.name) && plain(person.name) === plain(card.name)) return [{ card, sure: false }];
    const [m] = suggestAthleteLinks({ id: card.id, name: card.name ?? '', phone: card.phone }, [{ id: 'person', name: person.name ?? '', phone: person.phone }]);
    return m && m.confidence !== 'weak' ? [{ card, sure: m.confidence === 'exact' }] : [];
  });
  if (!found.length) return null;
  const forms = await sentForm(db, found.map((f) => f.card));
  // The form they sent before the line in the file: linking sets the line aside (linkCard), never the form.
  const rank = (f: (typeof found)[number]) => (forms.has(f.card.id) ? 2 : 0) + (f.sure ? 1 : 0);
  const best = found.sort((a, b) => rank(b) - rank(a))[0];
  return { cardId: best.card.id, name: best.card.name ?? '', since: best.card.created_at, from: forms.has(best.card.id) ? 'form' : 'file', sure: best.sure };
}

/** Everybody who is not only a line in the academy's file: as the academy's board tells them apart. */
async function sentForm(db: Db, cards: Card[]): Promise<Set<string>> {
  const out = new Set(cards.filter((c) => c.source !== 'import').map((c) => c.id));
  const file = cards.filter((c) => c.source === 'import').map((c) => c.id);
  if (!file.length) return out;
  const { data, error } = await db.from('academy_candidate_events').select('candidate_id').eq('stage', 'form').in('candidate_id', file);
  if (error && !isSchemaMissing(error)) throw error;
  for (const e of (data ?? []) as Array<{ candidate_id: string }>) out.add(e.candidate_id);
  return out;
}

interface Request { id: string; email: string; full_name: string | null; phone: string | null; athlete_id: string | null }

const no = (status: number, code: string, message: string) => NextResponse.json({ error: code, code, message }, { status });

/**
 * The step before an approval into the club. Null = go on and approve. `place` is what the approver answered, if asked.
 */
export async function askWhereFirst(db: Db, who: Who, place: unknown, caller: VerifiedCaller): Promise<Response | null> {
  const wait = await academyWait(db, who);
  if (!wait) return null;
  if (place === 'academy') return await sendToAcademy(db, who, wait, caller);
  if (place === 'club') return await keepInClub(db, who, wait, caller);
  return NextResponse.json({
    error: 'waits_for_academy', code: 'waits_for_academy',
    message: wait.from === 'form' ? 'יש גם טופס פתוח לאקדמיה בשם הזה. באתר אפשר לבחור לאן להכניס.' : 'השם הזה מופיע גם בקובץ של האקדמיה. באתר אפשר לבחור לאן להכניס.',
    academy: { name: wait.name, since: wait.since, from: wait.from, sure: wait.sure },
  }, { status: 409 });
}

/**
 * The club it is. When the club's request and the academy's form stand on ONE account, the account leaves the academy
 * first: otherwise this approval would let them in as an academy trainee, with no coach. Another account's card stays
 * with the academy, which sees on it that they are in the club.
 */
async function keepInClub(db: Db, who: Who, wait: AcademyWait, caller: VerifiedCaller): Promise<Response | null> {
  const { data, error } = await db.from('academy_candidates').select('athlete_id').eq('id', wait.cardId).maybeSingle();
  if (error) throw error;
  const onCard = (data as { athlete_id: string | null } | null)?.athlete_id ?? null;
  if (!onCard) return null;
  const { data: row, error: rowError } = await db.from('athletes').select('id, email, approved, is_academy').eq('id', onCard).maybeSingle();
  if (rowError) throw rowError;
  const account = row as { id: string; email: string | null; approved: boolean | null; is_academy: boolean | null } | null;
  if (!account || account.approved === true || account.is_academy !== true) return null;
  const mine = account.id === who.athleteId || (await readPerson(db, who)).emails.includes(plain(account.email));
  if (!mine) return null;
  const moved = await toClubAction(wait.cardId, caller);
  return moved.ok ? null : no(409, 'not_moved', 'לא הצלחנו להעביר מהאקדמיה למועדון. כדאי לרענן ולנסות שוב.');
}

/**
 * The academy it is: nobody is let in and nothing is sent. The club's request hangs on the person's one account, so it
 * leaves the club's list and the academy's acceptance closes it (lib/onboarding/approval-sync).
 */
async function sendToAcademy(db: Db, who: Who, wait: AcademyWait, caller: VerifiedCaller): Promise<Response> {
  const now = new Date().toISOString();
  const { data: cardRow, error: cardError } = await db.from('academy_candidates').select('athlete_id, email, phone, source').eq('id', wait.cardId).maybeSingle();
  if (cardError) throw cardError;
  const card = cardRow as { athlete_id: string | null; email: string | null; phone: string | null; source: string | null } | null;
  if (!card) return no(409, 'changed', 'הכרטיס באקדמיה השתנה עכשיו. כדאי לרענן ולנסות שוב.');

  let request: Request | null = null;
  let atAddress: string | null = null;
  if (who.requestId) {
    const { data, error } = await db.from('signup_requests').select('id, email, full_name, phone, athlete_id').eq('id', who.requestId).eq('status', 'pending').maybeSingle();
    if (error) throw error;
    if (!data) return no(409, 'request-changed', 'הבקשה השתנתה עכשיו. כדאי לרענן ולבדוק אותה שוב.');
    request = data as unknown as Request;
    if (!request.athlete_id) {
      // A waiting account at their address that the request does not name yet.
      const at = await rowsAtAddress<{ id: string; email: string }>(db.from('athletes').select('id, email').eq('coach_id', COACH_ID), 'email', request.email);
      if (at.error) throw at.error;
      atAddress = at.data[0]?.id ?? null;
    }
  }

  // Their own account, when they have one: a Strava sign-in, or a row at the request's address. Else the one on the card.
  const own = who.athleteId ?? request?.athlete_id ?? atAddress;
  let accountId = own ?? card.athlete_id;
  const ids = [own, card.athlete_id].filter((x): x is string => !!x);
  if (ids.length && (await u21Among(db, ids)).size) return no(400, 'u21_member', 'מי שבמסלול עד גיל 21 לא עובר לאקדמיה מכאן.');
  if (own && await rowGivesMore(db, own, caller)) return no(403, 'protected', 'רק מנהל יכול להעביר את החשבון הזה.');

  const req = request;
  const undo: Array<() => PromiseLike<{ error: unknown }>> = [];
  const back = async () => { for (const step of undo.reverse()) { const { error } = await step(); if (error) console.error('also-academy: not put back:', errorCode(error)); } };
  try {
    if (!accountId) {
      if (!req) return no(409, 'changed', 'הכרטיס באקדמיה השתנה עכשיו. כדאי לרענן ולנסות שוב.');
      accountId = await openAccount(db, { req, account: null, token: randomBytes(16).toString('hex'), bandId: null, undo });
      if (!accountId) return no(409, 'changed', 'כבר יש חשבון עם הכתובת הזו. כדאי לרענן ולנסות שוב.');
    } else if (own) {
      const { data, error } = await db.from('athletes').select('is_academy, group_id, approved').eq('id', own).maybeSingle();
      if (error) throw error;
      const was = data as { is_academy: boolean | null; group_id: string | null; approved: boolean | null } | null;
      if (!was || was.approved === true) return no(409, 'changed', 'כבר אישרו את האדם הזה. כדאי לרענן.');
      // Off the club's list (the account the academy's form opened is not on it). They sign in with this account already, so it is never marked as one the form opened.
      if (was.is_academy !== true) {
        const { data: put, error: putError } = await db.from('athletes').update({ is_academy: true, group_id: null }).eq('id', own).not('approved', 'is', true).select('id');
        if (putError) throw putError;
        if (!put?.length) return no(409, 'changed', 'כבר אישרו את האדם הזה. כדאי לרענן.');
        undo.push(() => db.from('athletes').update({ is_academy: was.is_academy, group_id: was.group_id }).eq('id', own).not('approved', 'is', true));
      }
    }

    if (req && req.athlete_id !== accountId) {
      const { error } = await db.from('signup_requests').update({ athlete_id: accountId, status_grant_used_at: now }).eq('id', req.id).eq('status', 'pending');
      if (error) throw error;
      undo.push(() => db.from('signup_requests').update({ athlete_id: req.athlete_id, status_grant_used_at: null }).eq('id', req.id));
    }
    // A line of the academy's file becomes an applicant, or no list would show them.
    if (wait.from === 'file') {
      const fill = { ...(!card.email && req && !isSyntheticAuthEmail(req.email) ? { email: req.email } : {}), ...(!card.phone && req?.phone ? { phone: req.phone } : {}) };
      const { error } = await db.from('academy_candidates').update({ source: 'club', updated_at: now, ...fill }).eq('id', wait.cardId);
      if (error) throw error;
      undo.push(() => db.from('academy_candidates').update({ source: card.source, email: card.email, phone: card.phone }).eq('id', wait.cardId));
    }
    // Last: it deletes the account the form opened, which has no way back.
    if (accountId !== card.athlete_id) {
      const { data: athlete, error } = await db.from('athletes').select('id, academy_intake').eq('id', accountId).maybeSingle();
      if (error) throw error;
      const linked = await linkCard(db, wait.cardId, athlete as { id: string; academy_intake?: unknown }, { updated_at: now });
      if (linked.result !== 'linked') { await back(); return no(409, 'changed', 'לא הצלחנו לחבר לכרטיס באקדמיה. כדאי לעשות את זה ממסך האקדמיה.'); }
    }
  } catch (err) {
    await back();
    throw err;
  }
  return NextResponse.json({ ok: true, placed: 'academy', code: 'placed_academy', name: wait.name });
}
