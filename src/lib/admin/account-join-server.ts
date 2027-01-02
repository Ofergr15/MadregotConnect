import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import type { SessionUser } from '@/lib/auth-session';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { keyed } from '@/lib/join-flow/limits';
import { addressProven } from '@/lib/join-flow/joiner';
import { endChatSession } from '@/lib/stream/end-chat';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { groupDisplayName } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { blockOf, follows, mailChoice, whoStays, type JoinAccount, type JoinBlock, type MailChoice, type Swap } from './account-join';
import type { InquiriesAccess } from './inquiries-access';
import { NotRead, readInquiries } from './leads-server';
import { UNDO_DAYS } from './signup-twins';

/**
 * Joining a second account, or a form, of one person into the account with their history. An admin's decision, and nothing is sent to anybody.
 * All the writing is one database function (supabase/drafts/account_joins.NOT-RUN.sql): all of it happens or none, and the way back is exact.
 * Contract: docs/native-contracts/account-join.md.
 */
type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;
type Caller = Pick<SessionUser, 'athleteId' | 'role' | 'roles' | 'isSuperUser' | 'canApprove'>;

export const JOINS_TABLE = 'account_joins';
const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
export const joinErr = (status: number, code: string, why?: JoinBlock) => NextResponse.json({ error: code, code, ...(why ? { why } : {}) }, { status, headers: NO_STORE });
const ok = (body: object) => NextResponse.json({ ok: true, ...body }, { headers: NO_STORE });
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

interface Join { id: string; kept_id: string; other_id: string | null; request_id: string | null; verdict: 'different' | 'joined'; decided_at: string }
const COLS = 'id, kept_id, other_id, request_id, verdict, decided_at';

/** Every decision that stands. The table is not there yet = none. */
export async function accountJoins(db: Db): Promise<Join[]> {
  try {
    return await fetchAllRows<Join>((from, to) => db.from(JOINS_TABLE).select(COLS).is('undone_at', null).order('id').range(from, to) as never);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

const untilOf = (j: Join) => new Date(Date.parse(j.decided_at) + UNDO_DAYS * 86_400_000).toISOString();
/** For the card of the account that stayed. `undoUntil: null` = more than 30 days ago. */
export const joinedFor = (joins: readonly Join[], athleteIds: readonly string[], now = Date.now()) => joins
  .filter((j) => j.verdict === 'joined' && athleteIds.includes(j.kept_id))
  .map((j) => ({ id: j.id, kind: j.other_id ? 'account' as const : 'form' as const, at: j.decided_at, undoUntil: Date.parse(untilOf(j)) > now ? untilOf(j) : null }));
/** Said to be two people: this sign-up and that member. */
export const saidDifferent = (joins: readonly Join[], member: string, athleteIds: readonly string[], refs: readonly string[]) => joins.some((j) => j.verdict === 'different'
  && ((j.other_id !== null && ((j.kept_id === member && athleteIds.includes(j.other_id)) || (j.other_id === member && athleteIds.includes(j.kept_id))))
    || (j.kept_id === member && j.request_id !== null && refs.includes(`signup:${j.request_id}`))));

// ── THE TWO ──────────────────────────────────────────────────────────────────

const ACCOUNT = 'id, name, email, phone, status, approved, role, extra_roles, is_super_user, is_approver, is_academy, academy_coach_id, group_id, has_garmin, has_strava, strava_athlete_id, apple_sub, last_seen_at, created_at';
interface Account extends JoinAccount { groupId: string | null; coachId: string | null }

async function readAccount(db: Db, id: string): Promise<Account | null> {
  const [row, runs, leads] = await Promise.all([
    db.from('athletes').select(ACCOUNT).eq('id', id).maybeSingle(),
    db.from('athlete_activities').select('id', { count: 'exact', head: true }).eq('athlete_id', id),
    db.from('pack_leaders').select('athlete_id').eq('athlete_id', id).limit(1),
  ]);
  if (row.error) throw row.error;
  if (runs.error) throw runs.error;
  if (leads.error && !isMissingTable(leads.error)) throw leads.error;
  const a = row.data as Row | null;
  if (!a) return null;
  return {
    id, name: text(a.name), email: text(a.email), phone: text(a.phone), status: text(a.status), approved: a.approved === true,
    role: text(a.role), extraRoles: (a.extra_roles as string[] | null) ?? [], superUser: a.is_super_user === true, approver: a.is_approver === true,
    packLeader: !!leads.data?.length, isAcademy: a.is_academy === true, garmin: a.has_garmin === true, strava: a.has_strava === true,
    stravaId: a.strava_athlete_id == null ? null : String(a.strava_athlete_id), apple: text(a.apple_sub) !== null,
    lastSeenAt: text(a.last_seen_at), createdAt: text(a.created_at), runs: runs.count ?? 0, groupId: text(a.group_id), coachId: text(a.academy_coach_id),
  };
}

interface Form { id: string; name: string | null; email: string | null; phone: string | null; status: string | null; createdAt: string | null; proven: boolean }
interface Pair { kept: Account; other: Account | null; form: Form | null; block: JoinBlock | null; mail: MailChoice; follows: Swap[] }

/** A sign-up of the caller's list and a member. Somebody under 21, or a test account, is never one of the two. */
async function readPair(db: Db, caller: Caller, access: InquiriesAccess, ref: string, member: string): Promise<Pair | 'not_found' | 'by_hand' | 'forbidden'> {
  const [list, youth, test, m] = await Promise.all([
    readInquiries(db, { ...access, youth: false }, new Date().toISOString(), { timeline: false }),
    youthAthleteIds(db as never), testAccountIds(db as never, { orThrow: true }), readAccount(db, member),
  ]);
  if (youth.failed) throw new NotRead('who is under 21');
  const lead = list.leads.find((l) => l.refs.includes(ref));
  if (!lead || !m || [member, ...lead.athleteIds].some((id) => youth.ids.has(id) || test.has(id)) || lead.athleteIds.includes(member)) return 'not_found';
  let pair: Pair;
  if (lead.athleteIds.length === 1) {
    const mine = await readAccount(db, lead.athleteIds[0]);
    if (!mine) return 'not_found';
    const two = whoStays(m, mine) as [Account, Account] | null;
    if (!two) return 'by_hand';
    const [kept, other] = two;
    // Signed in once = the address is theirs: every way in goes through a code, Strava or Apple.
    const mail = mailChoice(kept.email, other.email, other.lastSeenAt !== null);
    pair = { kept, other, form: null, block: blockOf(kept, other), mail, follows: follows(kept, other) };
  } else {
    // Only a form, with no account behind it. A line of the academy's own file is linked to an account from the academy's card.
    if (lead.athleteIds.length || lead.refs.length !== 1 || !ref.startsWith('signup:')) return 'by_hand';
    const { data, error } = await db.from('signup_requests').select('id, full_name, email, phone, status, intake, created_at').eq('id', ref.slice(7)).maybeSingle();
    if (error) throw error;
    const r = data as Row | null;
    if (!r) return 'not_found';
    const form: Form = { id: String(r.id), name: text(r.full_name), email: text(r.email), phone: text(r.phone), status: text(r.status), createdAt: text(r.created_at), proven: addressProven(r.intake, text(r.email)) };
    const block = m.status !== 'active' || !m.approved || form.status !== 'pending' ? 'changed' as const : null;
    pair = { kept: m, other: null, form, block, mail: mailChoice(m.email, form.email, form.proven), follows: [] };
  }
  // Whoever holds the new address opens this account with everything it may do.
  return (await rowGivesMore(db as never, pair.kept.id, caller)) ? 'forbidden' : pair;
}

/** Changes with every detail of the two: what is joined is what was on the screen. */
const markOf = (p: Pair): string => keyed('account-join-v1', JSON.stringify([p.kept, p.other, p.form, p.block, p.follows].map((x) => (x && typeof x === 'object' && 'runs' in x ? { ...x, lastSeenAt: x.lastSeenAt !== null, runs: 0 } : x)))).slice(0, 22);

/** The same run in both: it stays where it is, and the account that stays has its own copy. Counted as the database function does. */
async function runsInBoth(db: Db, kept: string, other: string): Promise<number> {
  const of = (id: string) => fetchAllRows<{ start_time: string | null; strava_activity_id: number | null }>((from, to) =>
    db.from('athlete_activities').select('id, start_time, strava_activity_id').eq('athlete_id', id).order('id').range(from, to) as never);
  const [mine, theirs] = await Promise.all([of(kept), of(other)]);
  const strava = new Set(mine.flatMap((r) => r.strava_activity_id ?? []));
  const at = mine.flatMap((r) => (r.start_time ? [Date.parse(r.start_time)] : [])).sort((a, b) => a - b);
  return theirs.filter((r) => (r.strava_activity_id !== null && strava.has(r.strava_activity_id))
    || (r.start_time !== null && at.some((t) => Math.abs(t - Date.parse(r.start_time!)) <= 300_000))).length;
}

/** GET: the two accounts, which one stays and what moves. Nothing is written. */
export async function compareAccounts(db: Db, caller: Caller, access: InquiriesAccess, ref: string, member: string): Promise<Response> {
  const p = await readPair(db, caller, access, ref, member);
  if (p === 'forbidden') return joinErr(403, 'forbidden');
  if (p === 'not_found') return joinErr(404, 'not_found');
  if (p === 'by_hand') return joinErr(409, 'by_hand');
  const [groups, coach, both] = await Promise.all([
    db.from('groups').select('id, name').eq('coach_id', COACH_ID),
    p.kept.coachId ? db.from('athletes').select('name').eq('id', p.kept.coachId).maybeSingle() : null,
    p.other?.runs ? runsInBoth(db, p.kept.id, p.other.id) : 0,
  ]);
  if (groups.error) throw groups.error;
  if (coach?.error) throw coach.error;
  const pack = (groups.data as Array<{ id: string; name: string | null }>).find((g) => g.id === p.kept.groupId);
  const ways = (a: JoinAccount) => [...(a.strava || a.stravaId ? ['strava'] : []), ...(a.garmin ? ['garmin'] : []), ...(a.apple ? ['apple'] : [])];
  return NextResponse.json({
    kept: { athleteId: p.kept.id, name: p.kept.name, since: p.kept.createdAt, runs: p.kept.runs, connections: ways(p.kept) },
    other: p.other
      ? { kind: 'account', athleteId: p.other.id, name: p.other.name, since: p.other.createdAt, runs: p.other.runs, connections: ways(p.other) }
      : { kind: 'form', athleteId: null, name: p.form!.name, since: p.form!.createdAt, runs: 0, connections: [] },
    // As they are on the account that stays, and as they will be.
    stays: { pack: pack ? { id: pack.id, name: groupDisplayName(pack.name ?? '') } : null, coach: text((coach?.data as Row | null)?.name), role: p.kept.role ?? 'runner', academy: p.kept.isAcademy },
    runs: { moves: Math.max(0, (p.other?.runs ?? 0) - both), inBoth: both },
    mail: p.mail, follows: p.follows, blocked: p.block, mark: markOf(p),
  }, { headers: NO_STORE });
}

// ── WRITING ──────────────────────────────────────────────────────────────────

/** What failed, as an answer. Before the SQL: 503, and nothing changed. */
export function joinFailed(what: string, error: unknown): Response {
  const code = (error as { code?: string } | null)?.code;
  console.error(`[admin/account-join] ${what}:`, errorCode(error));
  if (error instanceof NotRead) return joinErr(503, 'not_read');
  if (isMissingTable(error) || code === 'PGRST202' || code === '42883') return joinErr(503, 'unavailable');
  // One of the two rows holds something that only one row may hold. All of it was put back.
  return code === '23505' ? joinErr(409, 'by_hand') : joinErr(500, 'not_saved');
}

type Answer = { refused?: string; id?: string; runs?: number; twins?: number; ok?: boolean } | null;

/** POST: "these are two people", or joined. */
export async function decideAccounts(db: Db, caller: Caller, access: InquiriesAccess, body: { ref: string; member: string; verdict: 'different' | 'joined'; mark: unknown; mail: 'kept' | 'other' }): Promise<Response> {
  const p = await readPair(db, caller, access, body.ref, body.member);
  if (p === 'forbidden') return joinErr(403, 'forbidden');
  if (p === 'not_found') return joinErr(404, 'not_found');
  if (p === 'by_hand') return joinErr(409, 'by_hand');
  if (body.verdict === 'different') {
    const { data, error } = await db.from(JOINS_TABLE).insert({ kept_id: p.kept.id, other_id: p.other?.id ?? null, request_id: p.form?.id ?? null, verdict: 'different', decided_by: caller.athleteId ?? null }).select('id').single();
    if (error) throw error;
    return ok({ id: (data as { id: string }).id });
  }
  if (body.mark !== markOf(p)) return joinErr(409, 'changed');
  if (p.block) return joinErr(409, p.block === 'changed' ? 'changed' : 'by_hand', p.block);
  if (body.mail === 'other' && !p.mail.may) return joinErr(400, 'bad_request');
  const swapped: Swap[] = [...(body.mail === 'other' ? ['email' as const] : []), ...p.follows];
  const { data, error } = await db.rpc('join_accounts', { p_kept: p.kept.id, p_other: p.other?.id ?? null, p_request: p.form?.id ?? null, p_swapped: swapped, p_by: caller.athleteId ?? null });
  if (error) throw error;
  const out = data as Answer;
  if (!out?.id) return joinErr(409, out?.refused === 'by_hand' ? 'by_hand' : 'changed');
  // The second account's seats in the chats. Behind its own switch, written down, and undone when the account is back (lib/stream/chat-return).
  if (p.other) await endChatSession(p.other.id, db);
  return ok({ id: out.id, athleteId: p.kept.id, runs: out.runs ?? 0 });
}

/** DELETE: the two are as they were, apart from what happened since on the account that stayed. */
export async function undoAccounts(db: Db, caller: Caller, id: string): Promise<Response> {
  const { data: row, error: notRead } = await db.from(JOINS_TABLE).select(COLS).eq('id', id).is('undone_at', null).maybeSingle();
  if (notRead) throw notRead;
  const j = row as Join | null;
  if (!j) return joinErr(404, 'not_found');
  if (await rowGivesMore(db as never, j.kept_id, caller)) return joinErr(403, 'forbidden');
  if (j.verdict === 'different') {
    const { error } = await db.from(JOINS_TABLE).update({ undone_at: new Date().toISOString(), undone_by: caller.athleteId ?? null }).eq('id', id).is('undone_at', null);
    if (error) throw error;
    return ok({});
  }
  const { data, error } = await db.rpc('undo_account_join', { p_id: id, p_by: caller.athleteId ?? null });
  if (error) throw error;
  const out = data as Answer;
  if (out?.ok) return ok({});
  return out?.refused === 'not_found' ? joinErr(404, 'not_found') : joinErr(409, out?.refused === 'too_late' ? 'too_late' : 'changed');
}
