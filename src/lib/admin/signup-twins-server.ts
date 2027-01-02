import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import type { SessionUser } from '@/lib/auth-session';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { COACH_ID } from '@/lib/constants';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { keyed } from '@/lib/join-flow/limits';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { publicStatusFor, type PublicSignupStatus } from '@/lib/onboarding/signup-status';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { groupDisplayName } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { accountJoins, joinedFor, saidDifferent } from './account-join-server';
import type { InquiriesAccess } from './inquiries-access';
import { TWIN_ASIDE_REASON, type Lead } from './leads';
import { NotRead, readInquiries, type InquiryRows } from './leads-server';
import { answersOfClub, askedOfAcademy, askedOfClub, type FormReads } from './signup-answers';
import { findTwins, mayTake, pairKey, TWIN_FIELDS, UNDO_DAYS, waitsForUs, type Twin, type TwinField, type TwinForm, type TwinLead } from './signup-twins';

/**
 * Joining two sign-ups of one person (Ofer, 2.1.2027). Always a person's decision, and nothing is sent to anybody.
 *
 * One form stays and the other is set aside: a club request gets the status 'moved', an academy card goes to the archive with its own reason.
 * Nothing is deleted. Where the person who decides wants a detail from the other form, the two details change places, so the way back is the
 * same change again and no copy of anybody's details is kept anywhere. Only two forms that wait, and only for 30 days.
 * An account that somebody was let in with is never touched here. Contract: docs/native-contracts/signup-twins.md.
 */
type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;
type Caller = Pick<SessionUser, 'athleteId' | 'role' | 'roles' | 'isSuperUser' | 'viewingAsBy'>;

export const TWINS_TABLE = 'signup_twins';
const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
export const twinErr = (status: number, code: string) => NextResponse.json({ error: code, code }, { status, headers: NO_STORE });
const ok = (body: object) => NextResponse.json({ ok: true, ...body }, { headers: NO_STORE });

interface Decision { id: string; kept_ref: string; other_ref: string; verdict: 'different' | 'merged'; swapped: TwinField[]; decided_at: string }
const COLS = 'id, kept_ref, other_ref, verdict, swapped, decided_at';
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Every decision that stands. The table is not there yet = none. */
async function decisions(db: Db): Promise<Decision[]> {
  try {
    return await fetchAllRows<Decision>((from, to) => db.from(TWINS_TABLE).select(COLS).is('undone_at', null).order('id').range(from, to) as never);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

const undoUntil = (d: Decision) => new Date(Date.parse(d.decided_at) + UNDO_DAYS * 86_400_000).toISOString();
const mayUndo = (d: Decision, now: number) => Date.parse(undoUntil(d)) > now;

// ── THE MARK ON THE LIST ─────────────────────────────────────────────────────

export interface TwinMarks { twins: Map<string, Twin[]>; accounts: Map<string, ReturnType<typeof joinedFor>>; merged: Map<string, Array<{ id: string; ref: string; at: string; undoUntil: string | null }>> }

/** For the list of 'פניות', over everybody in it and before it is narrowed to a stage. Throws when something was not read. */
export async function twinMarks(db: Db, read: Pick<InquiryRows, 'leads' | 'approved' | 'under21' | 'compare'>, accountsOn = false): Promise<TwinMarks> {
  const [made, joins, youth, test] = await Promise.all([decisions(db), accountJoins(db), youthAthleteIds(db as never), testAccountIds(db as never, { orThrow: true })]);
  if (youth.failed) throw new NotRead('who is under 21');
  const out = (id: string) => youth.ids.has(id) || test.has(id);
  const leads = read.leads.filter((l) => !read.under21.has(l.ref) && !l.athleteIds.some(out));
  const asleep = new Set(joins.flatMap((j) => (j.verdict === 'joined' && j.other_id ? [j.other_id] : [])));
  const twins = findTwins({
    leads, members: read.compare.members.filter((m) => !out(m.id) && !asleep.has(m.id)), approved: read.approved, left: read.compare.left,
    different: new Set(made.filter((d) => d.verdict === 'different').map((d) => pairKey(d.kept_ref, d.other_ref))),
    ...(accountsOn ? { accounts: { different: (member: string, l: TwinLead) => saidDifferent(joins, member, l.athleteIds, l.refs) } } : {}),
  });
  const now = Date.now();
  const accounts: TwinMarks['accounts'] = new Map();
  for (const l of accountsOn ? leads : []) { const mine = joinedFor(joins, l.athleteIds, now); if (mine.length) accounts.set(l.ref, mine); }
  const merged: TwinMarks['merged'] = new Map();
  for (const l of leads) {
    const mine = made.filter((d) => d.verdict === 'merged' && l.refs.includes(d.kept_ref));
    if (mine.length) merged.set(l.ref, mine.map((d) => ({ id: d.id, ref: d.other_ref, at: d.decided_at, undoUntil: mayUndo(d, now) ? undoUntil(d) : null })));
  }
  return { twins, accounts, merged };
}

// ── THE TWO FORMS ────────────────────────────────────────────────────────────

interface Read { form: TwinForm; row: Row; account: Row | null }

/** One form as it is now. null = there is no such form. Throws when it was not read. */
async function readForm(db: Db, ref: string): Promise<Read | null> {
  const [source, id] = ref.split(':') as ['signup' | 'academy', string];
  const { data, error } = source === 'signup'
    ? await db.from('signup_requests').select('id, email, full_name, phone, status, group_id, intake, athlete_id, notify_email, created_at').eq('id', id).maybeSingle()
    : await db.from('academy_candidates').select('id, name, email, phone, source, athlete_id, accepted_at, archived_at, archived_reason, intake, created_at').eq('id', id).maybeSingle();
  if (error) throw error;
  const row = data as Row | null;
  if (!row) return null;
  let account: Row | null = null;
  if (text(row.athlete_id)) {
    const found = await db.from('athletes').select('id, name, email, phone, approved, status, onboarding_status, last_seen_at, group_id').eq('id', row.athlete_id as string).maybeSingle();
    if (found.error) throw found.error;
    account = found.data as Row | null;
  }
  const aside = source === 'signup' ? row.status === 'moved' : row.archived_reason === TWIN_ASIDE_REASON;
  const open = source === 'signup' ? row.status === 'pending' : !row.accepted_at && !row.archived_at;
  const kind = !account || account.approved === true || account.status === 'removed' ? null
    : account.onboarding_status === 'academy_pending' ? 'academy' as const
      : isSyntheticAuthEmail(text(account.email)) ? 'strava' as const : null;
  const form: TwinForm = {
    ref, source, name: text(source === 'signup' ? row.full_name : row.name), phone: text(row.phone), groupId: text(row.group_id),
    email: isSyntheticAuthEmail(text(row.email)) ? null : text(row.email),
    account: account && kind ? { id: String(account.id), kind } : null,
    // An account of any other kind, or one that was let in: not two sign-ups any more.
    state: aside ? 'aside' : open && (!account || kind) ? 'waiting' : 'decided',
  };
  return { form, row, account };
}

/** Changes with every detail of the two forms: what is joined is what was on the screen. */
const markOf = (a: TwinForm, b: TwinForm): string => keyed('signup-twins-v1', JSON.stringify([a, b].sort((x, y) => x.ref.localeCompare(y.ref))
  .map((f) => [f.ref, f.name, f.email, f.phone, f.groupId, f.account?.id ?? null, f.state]))).slice(0, 22);

const needsManager = (...refs: string[]) => refs.some((r) => r.startsWith('academy:'));

/** Everybody this caller may compare: never somebody under 21, whoever asks. */
const seen = (db: Db, access: InquiriesAccess) => readInquiries(db, { ...access, youth: false }, new Date().toISOString(), { timeline: false });

/** Two different people of the list, each with one form. Otherwise why not. */
function pairOf(leads: Lead[], approved: ReadonlySet<string>, a: string, b: string): 'not_found' | 'by_hand' | null {
  const [x, y] = [a, b].map((ref) => leads.find((l) => l.refs.includes(ref)));
  if (!x || !y || x.ref === y.ref) return 'not_found';
  return x.refs.length > 1 || y.refs.length > 1 || !waitsForUs(x, approved) || !waitsForUs(y, approved) ? 'by_hand' : null;
}

/** What one side of the comparison shows. The caller approves, so the details are theirs to see; each form's answers only to whoever reads that form. */
function sideOf(r: Read, reads: FormReads, packs: Array<{ id: string; name: string }>, now: Date) {
  const club = r.form.source === 'signup';
  const mayRead = club ? reads.club : reads.academy;
  return {
    ref: r.form.ref, track: club ? 'club' : 'academy',
    from: r.form.account?.kind === 'strava' ? 'strava' : !club && r.row.source !== 'form' ? 'file' : 'form',
    name: r.form.name ?? text(r.account?.name), email: r.form.email, phone: r.form.phone, leftEmail: club ? text(r.row.notify_email) : null,
    pack: packs.find((p) => p.id === r.form.groupId) ?? null, createdAt: r.row.created_at, state: r.form.state,
    ...(mayRead ? {
      asked: club ? askedOfClub({ ...r.row, status: r.row.status === 'moved' ? 'pending' : r.row.status }, packs) : askedOfAcademy(r.row.intake),
      answers: club ? answersOfClub(r.row, now) : null,
    } : {}),
  };
}

/** GET: the two side by side, and what may be done with them. */
export async function compareTwins(db: Db, caller: Caller, access: InquiriesAccess, reads: FormReads, a: string, b: string): Promise<Response> {
  const [list, made, one, two, groups] = await Promise.all([
    seen(db, access), decisions(db), readForm(db, a), readForm(db, b), db.from('groups').select('id, name').eq('coach_id', COACH_ID),
  ]);
  if (groups.error) throw groups.error;
  const decision = made.find((d) => pairKey(d.kept_ref, d.other_ref) === pairKey(a, b)) ?? null;
  const joined = decision?.verdict === 'merged' ? decision : null;
  // The one that was set aside is in no list; the one that stayed says who may see the two.
  const why = joined ? (list.leads.some((l) => l.refs.includes(joined.kept_ref)) ? null : 'not_found') : pairOf(list.leads, list.approved, a, b);
  if (!one || !two || why === 'not_found') return twinErr(404, 'not_found');
  const packs = ((groups.data ?? []) as Array<{ id: string; name: string | null }>).map((g) => ({ id: g.id, name: groupDisplayName(g.name ?? '') }));
  const now = new Date();
  const keep: Record<string, TwinField[]> = {};
  if (!joined && !why && one.form.state === 'waiting' && two.form.state === 'waiting') {
    for (const [x, y] of [[one.form, two.form], [two.form, one.form]]) { const take = mayTake(x, y); if (take) keep[x.ref] = take; }
  }
  const manager = !needsManager(a, b) || isAcademyManager(caller);
  return NextResponse.json({
    a: sideOf(one, reads, packs, now), b: sideOf(two, reads, packs, now),
    mark: markOf(one.form, two.form),
    // Which of the two may stay, and what it may take from the other. Empty: these two are not joined here.
    keep: manager ? keep : {},
    blocked: joined || (manager && Object.keys(keep).length) ? null : manager ? 'by_hand' : 'academy_manager',
    decision: decision ? { id: decision.id, verdict: decision.verdict, keptRef: decision.kept_ref, at: decision.decided_at, undoUntil: !joined || mayUndo(joined, now.getTime()) ? undoUntil(decision) : null } : null,
  }, { headers: NO_STORE });
}

// ── WRITING ──────────────────────────────────────────────────────────────────

const table = (f: Pick<TwinForm, 'source'>) => (f.source === 'signup' ? 'signup_requests' : 'academy_candidates');
const idOf = (ref: string) => ref.split(':')[1];

/** `false` = it changed meanwhile. */
async function setAside(db: Db, f: TwinForm): Promise<boolean> {
  const at = new Date().toISOString();
  const { data, error } = f.source === 'signup'
    ? await db.from('signup_requests').update({ status: 'moved' }).eq('id', idOf(f.ref)).eq('status', 'pending').select('id')
    : await db.from('academy_candidates').update({ archived_at: at, archived_reason: TWIN_ASIDE_REASON, updated_at: at })
      .eq('id', idOf(f.ref)).is('accepted_at', null).is('archived_at', null).select('id');
  if (error) throw error;
  return !!data?.length;
}

async function bringBack(db: Db, f: Pick<TwinForm, 'source' | 'ref'>): Promise<boolean> {
  const { data, error } = f.source === 'signup'
    ? await db.from('signup_requests').update({ status: 'pending' }).eq('id', idOf(f.ref)).eq('status', 'moved').select('id')
    : await db.from('academy_candidates').update({ archived_at: null, archived_reason: null, updated_at: new Date().toISOString() })
      .eq('id', idOf(f.ref)).eq('archived_reason', TWIN_ASIDE_REASON).select('id');
  if (error && error.code !== '23505') throw error;   // 23505: another request of this address waits by now
  return !error && !!data?.length;
}

type Values = Pick<TwinForm, 'name' | 'email' | 'phone' | 'groupId'>;
const KEY: Record<TwinField, keyof Values> = { name: 'name', email: 'email', phone: 'phone', pack: 'groupId' };
const COLUMN = { signup: { name: 'full_name', email: 'email', phone: 'phone', pack: 'group_id' }, academy: { name: 'name', email: 'email', phone: 'phone', pack: '' } } as const;

/** Writes only while the form still has the details that were read, and is still open (or still aside). */
async function write(db: Db, f: TwinForm, values: Values, fields: readonly TwinField[]): Promise<boolean> {
  const patch = Object.fromEntries(fields.map((k) => [COLUMN[f.source][k], values[KEY[k]]]));
  let q = db.from(table(f)).update(patch).eq('id', idOf(f.ref));
  if (f.source === 'signup') q = q.eq('status', f.state === 'aside' ? 'moved' : 'pending');
  else q = f.state === 'aside' ? q.eq('archived_reason', TWIN_ASIDE_REASON) : q.is('archived_at', null).is('accepted_at', null);
  for (const k of fields) { const was = f[KEY[k]]; q = was === null ? q.is(COLUMN[f.source][k], null) : q.eq(COLUMN[f.source][k], was); }
  const { data, error } = await q.select('id');
  if (error && error.code !== '23505') throw error;
  return !error && !!data?.length;
}

/** The account the academy's form opened follows its card: acceptance mails the card's address and opens this account. */
async function writeAccount(db: Db, f: TwinForm, values: Values, fields: readonly TwinField[]): Promise<boolean> {
  if (f.account?.kind !== 'academy') return true;
  const patch: Row = {};
  // The roster's names are in Latin letters; another name stays on the card alone.
  if (fields.includes('name') && nameProblem(values.name) === null) patch.name = normalizeDisplayName(values.name);
  if (fields.includes('phone') && values.phone) patch.phone = values.phone;
  if (fields.includes('email') && values.email) patch.email = values.email.toLowerCase();
  if (!Object.keys(patch).length) return true;
  const { data, error } = await db.from('athletes').update(patch).eq('id', f.account.id).eq('approved', false).eq('onboarding_status', 'academy_pending').is('last_seen_at', null).select('id');
  if (error && error.code !== '23505') throw error;
  return !error && !!data?.length;
}

/** The chosen details change places. All of it, or nothing. */
async function swap(db: Db, kept: TwinForm, aside: TwinForm, fields: readonly TwinField[]): Promise<boolean> {
  if (!fields.length) return true;
  const after = (f: TwinForm, from: Values): TwinForm => ({ ...f, ...Object.fromEntries(fields.map((k) => [KEY[k], from[KEY[k]]])) });
  const undo: Array<() => Promise<boolean>> = [];
  try {
    if (await write(db, kept, aside, fields)) {
      undo.push(() => write(db, after(kept, aside), kept, fields));
      if (await write(db, aside, kept, fields)) {
        undo.push(() => write(db, after(aside, kept), aside, fields));
        if (await writeAccount(db, kept, aside, fields)) return true;
      }
    }
  } catch (error) {
    await takeBack(undo);
    throw error;
  }
  await takeBack(undo);
  return false;
}
async function takeBack(steps: Array<() => Promise<unknown>>): Promise<void> {
  for (const step of steps.reverse()) {
    const done = await step().catch((e: unknown) => { noteSwallowed('signup-twins.take-back', e); return false; });
    if (!done) console.error('[admin/signup-twins] a step was not taken back');
  }
}

const closeDecision = (db: Db, id: string) => db.from(TWINS_TABLE).update({ undone_at: new Date().toISOString() }).eq('id', id).is('undone_at', null).select('id');

/** What failed, as an answer. Before the SQL of the table or of the status 'moved': 503, and nothing changed. */
export function twinFailed(what: string, error: unknown): Response {
  const code = (error as { code?: string } | null)?.code;
  console.error(`[admin/signup-twins] ${what}:`, errorCode(error));
  if (error instanceof NotRead) return twinErr(503, 'not_read');
  return isMissingTable(error) || code === '23514' ? twinErr(503, 'unavailable') : twinErr(500, 'not_saved');
}

/** POST: "these are two people", or joined with `take` from the other form. */
export async function decideTwins(db: Db, caller: Caller, access: InquiriesAccess, body: { keep: string; other: string; mark: unknown; verdict: 'different' | 'merged'; take: TwinField[] }): Promise<Response> {
  const list = await seen(db, access);
  const why = pairOf(list.leads, list.approved, body.keep, body.other);
  if (why === 'not_found') return twinErr(404, 'not_found');
  if (body.verdict === 'merged' && needsManager(body.keep, body.other) && !isAcademyManager(caller)) return twinErr(403, 'academy_manager');
  const [kept, other] = await Promise.all([readForm(db, body.keep), readForm(db, body.other)]);
  if (!kept || !other) return twinErr(404, 'not_found');
  if (body.verdict === 'merged') {
    if (body.mark !== markOf(kept.form, other.form)) return twinErr(409, 'changed');
    const may = why || kept.form.state !== 'waiting' || other.form.state !== 'waiting' ? null : mayTake(kept.form, other.form);
    if (!may) return twinErr(409, 'by_hand');
    if (body.take.some((f) => !may.includes(f))) return twinErr(400, 'bad_request');
  }
  const take = TWIN_FIELDS.filter((f) => body.verdict === 'merged' && body.take.includes(f));
  // The record first: a form set aside with no record could not be brought back.
  const made = await db.from(TWINS_TABLE).insert({ kept_ref: body.keep, other_ref: body.other, verdict: body.verdict, swapped: take, decided_by: caller.athleteId ?? null }).select('id').single();
  if (made.error?.code === '23505') return twinErr(409, 'changed');   // somebody decided a moment ago
  if (made.error) throw made.error;
  const id = (made.data as { id: string }).id;
  if (body.verdict === 'different') return ok({ id });
  const steps: Array<() => Promise<unknown>> = [async () => !(await closeDecision(db, id)).error];
  try {
    if (await setAside(db, other.form)) {
      steps.push(() => bringBack(db, other.form));
      if (await swap(db, kept.form, { ...other.form, state: 'aside' }, take)) return ok({ id, ref: body.keep });
    }
  } catch (error) {
    await takeBack(steps);
    throw error;
  }
  await takeBack(steps);
  return twinErr(409, 'changed');
}

/** DELETE: the two are as they were before the decision. */
export async function undoTwins(db: Db, caller: Caller, access: InquiriesAccess, id: string): Promise<Response> {
  const { data, error } = await db.from(TWINS_TABLE).select(COLS).eq('id', id).is('undone_at', null).maybeSingle();
  if (error) throw error;
  const d = data as Decision | null;
  if (!d) return twinErr(404, 'not_found');
  const list = await seen(db, access);
  if (!list.leads.some((l) => l.refs.includes(d.kept_ref))) return twinErr(404, 'not_found');
  if (d.verdict === 'merged') {
    if (needsManager(d.kept_ref, d.other_ref) && !isAcademyManager(caller)) return twinErr(403, 'academy_manager');
    if (!mayUndo(d, Date.now())) return twinErr(409, 'too_late');
    const [kept, aside] = await Promise.all([readForm(db, d.kept_ref), readForm(db, d.other_ref)]);
    if (!kept || !aside || aside.form.state !== 'aside') return twinErr(409, 'changed');
    // They were let in, or told no, with these details: the details stay where they are.
    if (kept.form.state !== 'waiting') return twinErr(409, 'decided');
    if (!(await swap(db, kept.form, aside.form, d.swapped))) return twinErr(409, 'changed');
    const back = async () => {
      const [k, o] = await Promise.all([readForm(db, d.kept_ref), readForm(db, d.other_ref)]);
      return !!k && !!o && swap(db, k.form, o.form, d.swapped);
    };
    try {
      if (!(await bringBack(db, aside.form))) { await takeBack([back]); return twinErr(409, 'changed'); }
    } catch (e) { await takeBack([back]); throw e; }
  }
  // The forms are back either way. A record left open says "joined" about two forms that both wait, and the list does not believe it.
  const closed = await closeDecision(db, id);
  if (closed.error) console.error('[admin/signup-twins] the record stayed open:', errorCode(closed.error));
  return ok({});
}

// ── WHOEVER WAITS ELSEWHERE ──────────────────────────────────────────────────

/** The unapproved accounts of academy forms that were set aside: on no waiting list, and not let in. Not read = nobody. */
export async function accountsSetAsTwin(db: Db, athleteId?: string): Promise<Set<string>> {
  try {
    const q = db.from('academy_candidates').select('athlete_id').eq('archived_reason', TWIN_ASIDE_REASON);
    const { data, error } = await (athleteId ? q.eq('athlete_id', athleteId) : q);
    if (error) throw error;
    return new Set(((data ?? []) as Array<{ athlete_id: string | null }>).flatMap((c) => c.athlete_id ?? []));
  } catch (err) {
    noteSwallowed('signup-twins.accounts', err);
    return new Set();
  }
}

/**
 * For the phone that sent the form which was set aside: what became of the one that stayed. Only the status, never a name, an address or a
 * session. null = it was not joined with anything (it was moved to UNDER 21), or that was not read.
 */
export async function statusOfKept(db: Db, requestId: string): Promise<PublicSignupStatus | null> {
  try {
    const { data, error } = await db.from(TWINS_TABLE).select('kept_ref').eq('other_ref', `signup:${requestId}`).eq('verdict', 'merged').is('undone_at', null).maybeSingle();
    if (error) throw error;
    const [source, id] = ((data as { kept_ref?: string } | null)?.kept_ref ?? '').split(':');
    if (!id) return null;
    if (source === 'academy') {
      const card = await db.from('academy_candidates').select('accepted_at').eq('id', id).maybeSingle();
      if (card.error) throw card.error;
      return (card.data as { accepted_at?: string | null } | null)?.accepted_at ? 'approved' : 'pending';
    }
    const req = await db.from('signup_requests').select('status').eq('id', id).maybeSingle();
    if (req.error) throw req.error;
    return publicStatusFor((req.data as { status?: string } | null)?.status);
  } catch (err) {
    if (!isMissingTable(err)) noteSwallowed('signup-twins.status', err);
    return null;
  }
}
