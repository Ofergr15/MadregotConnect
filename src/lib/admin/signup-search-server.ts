// The reads and the rules of POST /api/admin/signup-search. Server-only.

import type { createServerClient } from '@/lib/supabase/server';
import type { SessionUser } from '@/lib/auth-session';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { hasRole } from '@/lib/auth/roles';
import { describeSwallowed } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { CONTACT_TABLE } from '@/lib/u21/contact-server';
import { youthAthleteIds } from '@/lib/youth/world';
import { entryStage, isRemoved, realEmail } from './entry-queue';
import { decidesOnPeople, isYouthInquiry, youthKeys } from './inquiries-access';
import { NotRead, readInquiries } from './leads-server';
import { norm, type Lead, type LeadTrack } from './leads';
import { signupState, type SignupPerson } from './signup-search';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;
type Caller = Pick<SessionUser, 'role' | 'roles' | 'isSuperUser' | 'canApprove' | 'viewingAsBy'>;

/**
 * Which tracks this caller searches: the ones they already handle, and no more.
 *   club      whoever lets people in
 *   academy   the academy manager and an admin, as GET /api/academy/candidates
 *   u21       an admin or the super user, never while viewing as somebody, as GET /api/u21/contact/requests.
 *             Without it, nobody under 21 is in the answer, whatever form they used.
 */
export interface SignupSearchScope { club: boolean; academy: boolean; u21: boolean }

export function signupSearchScope(c: Caller): SignupSearchScope {
  const admin = c.isSuperUser === true || hasRole(c, 'admin');
  return { club: decidesOnPeople(c), academy: isAcademyManager(c), u21: admin && !c.viewingAsBy };
}

const s = (v: unknown) => (typeof v === 'string' && v ? v : null);

async function read(db: Db, table: string, ...columnSets: string[]): Promise<Row[]> {
  for (const cols of columnSets) {
    try {
      return await fetchAllRows<Row>((from, to) =>
        db.from(table).select(cols).order('id').range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>);
    } catch (error) {
      if (isMissingTable(error)) return [];
      if (!isMissingColumn(error)) throw new NotRead(`${table}: ${describeSwallowed(error)}`);
    }
  }
  throw new NotRead(`${table}: a column is missing`);
}

/** Everybody this caller may find. Throws `NotRead`: a part that was not read must not look like "nobody by that name". */
export async function readSignupPeople(db: Db, scope: SignupSearchScope, now = new Date().toISOString()): Promise<SignupPerson[]> {
  const [{ leads }, accounts, contacts, youth] = await Promise.all([
    // Every door, under 21 too: who is under 21 is asked of the whole person, and only then are they left out (below).
    readInquiries(db, { level: 'read', view: 'full', youth: true }, now, { timeline: false }),
    read(db, 'athletes',
      'id, name, email, phone, status, is_academy, approved, last_seen_at, created_at',
      'id, name, email, phone, status, is_academy, created_at'),
    scope.u21 ? read(db, CONTACT_TABLE, 'id, full_name, phone, status, created_at') : [],
    youthAthleteIds(db as never),
  ]);
  if (youth.failed && !scope.u21) throw new NotRead('who is under 21');

  const byId = new Map(accounts.map((a) => [a.id as string, a]));
  const young = youthKeys(youth.ids, accounts.map((a) => ({ id: a.id as string, email: s(a.email) })));
  const hidden = { ids: new Set<string>(youth.ids), emails: new Set<string>(young.emails) };
  // A number is for whoever already has it on their own screen of that track.
  const phoneOf = (tracks: LeadTrack[], phone: string | null) =>
    (scope.u21 || (scope.academy && tracks.includes('academy')) ? phone : null);

  // The list of requests has no "contacted" of its own; here it is said.
  const called = new Set(contacts.filter((u) => u.status === 'contacted').map((u) => `u21:${u.id}`));

  const people: SignupPerson[] = [];
  const listed = new Set<string>();
  const seen = (l: Lead) => (scope.club && l.tracks.includes('club')) || (scope.academy && l.tracks.includes('academy')) || scope.u21;
  for (const l of leads) {
    for (const id of l.athleteIds) listed.add(id);
    if (isYouthInquiry(l, young) && !scope.u21) {
      for (const id of l.athleteIds) hidden.ids.add(id);
      for (const e of l.emails) hidden.emails.add(e);
      continue;
    }
    if (!seen(l)) continue;
    const rows: Row[] = l.athleteIds.flatMap((id) => { const a = byId.get(id); return a ? [a] : []; });
    people.push({
      ref: l.ref, refs: l.refs, name: l.name, track: l.track, tracks: l.tracks,
      ...signupState({ track: l.track, stage: l.track === 'u21' && l.stage === 'new' && called.has(l.ref) ? 'contacted' : l.stage, source: l.channel, removed: rows.some((a) => isRemoved({ status: s(a.status) })) }),
      since: l.since, email: l.email, phone: phoneOf(l.tracks, l.phone), athleteId: l.athleteId,
      names: [...new Set([l.name, ...rows.flatMap((a) => s(a.name) ?? [])])], emails: l.emails,
    });
  }

  const refs = new Set(leads.flatMap((l) => l.refs));
  for (const u of contacts) {
    const ref = `u21:${u.id}`;
    if (refs.has(ref)) continue;
    const name = s(u.full_name) ?? '—';
    people.push({
      ref, refs: [ref], name, track: 'u21', tracks: ['u21'],
      ...signupState({ track: 'u21', stage: String(u.status), source: null, removed: false }),
      since: s(u.created_at), email: null, phone: s(u.phone), athleteId: null, names: [name], emails: [],
    });
  }

  // An account with no form of its own: a member from before the forms, or one staff opened.
  for (const a of accounts) {
    const id = a.id as string;
    const email = norm(s(a.email));
    const academy = a.is_academy === true;
    if (listed.has(id) || !(scope.club || (scope.academy && academy))) continue;
    if (!scope.u21 && (hidden.ids.has(id) || (email && hidden.emails.has(email)))) continue;
    const track: LeadTrack = academy ? 'academy' : 'club';
    const name = s(a.name) ?? email ?? '—';
    const approved = a.approved === undefined || a.approved === true || (a.approved === null && a.status !== 'invited');
    const stage = entryStage({ approved, blocked: false, lastSeenAt: s(a.last_seen_at), hasWatch: true, hasPush: true });
    people.push({
      ref: `athlete:${id}`, refs: [], name, track, tracks: [track],
      ...signupState({ track: 'club', stage, source: null, removed: isRemoved(a as { status?: string | null }) }),
      since: s(a.created_at), email: realEmail(s(a.email)), phone: phoneOf([track], s(a.phone)), athleteId: id, names: [name], emails: email ? [email] : [],
    });
  }
  return people;
}
