import { apiError } from '@/lib/api-error';
import { hasRole } from '@/lib/auth/roles';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { u21Among } from '@/lib/academy/u21';
import { isFeatureEnabled } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { createServerClient } from '@/lib/supabase/server';
import { youthAthleteIds } from '@/lib/youth/world';
import { readyDeclaration } from './content';
import { ageGate, israelDay, managerStatusOf, mayReadAnswers, mayReview, readsSomebodysAnswers, type DeclarationStatus, type StatusRow } from './rules';
import { fileLink, type FileKind } from './files';
import { HEALTH_DECLARATIONS_TABLE, newestSignature, NO_STORE, off, type Db } from './service';

/**
 * Who sees somebody else's health declaration, for every route. The rule itself is `mayReadAnswers` (./rules):
 *   the owner, an admin, the academy manager, and an academy coach for their own trainees: the status, and the answers
 *   coach             the names of their own runners who are "in check" = every form no manager looked at yet, with a "yes" or
 *                     without. A club coach: members outside the academy, and trainees paired to them, and nothing else. An academy
 *                     coach: the trainees paired to them, and which of them did not fill it in
 *   anybody else      nothing
 * "מנהלי מדרגות" (club-numbers/access) is not asked: that list opens the numbers screen and nothing else.
 */
export type ReaderScope = 'club' | 'academy' | 'trainees';
type Who = Pick<VerifiedCaller, 'isSuperUser' | 'role' | 'roles' | 'athleteId' | 'viewingAsBy'>;

export function readerScope(c: Who): ReaderScope | null {
  if (!readsSomebodysAnswers(c)) return null;
  if (c.isSuperUser || hasRole(c, 'admin')) return 'club';
  return hasRole(c, 'academy_manager') ? 'academy' : 'trainees';
}

/** The trainees an academy coach holds now. Read for every request, and it throws when it was not read: not known is not theirs. */
async function ownTrainees(c: Who, db: Db): Promise<Set<string>> {
  if (!c.athleteId || !hasRole(c, 'academy_coach')) return new Set();
  return new Set(await traineeIdsOfCoach(db, c.athleteId, { orThrow: true }));
}
const notForYou = () => apiError(403, 'Not one of those who may read the declarations', 'forbidden');
export const isCoach = (c: Who): boolean => hasRole(c, 'coach') || hasRole(c, 'academy_coach');

export const OPENS_TABLE = 'health_declaration_opens';
interface Member { id: string; name: string | null; birth_date: string | null; approved: boolean | null; is_academy: boolean | null }
const MEMBER_COLUMNS = 'id, name, birth_date, approved, is_academy';

/** Not while viewing as somebody else, and only with the switch and an approved text. */
async function open(c: Who): Promise<{ denied: Response } | { denied: null; db: Db; version: number }> {
  if (c.viewingAsBy) return { denied: apiError(403, 'Not while viewing as somebody else', 'forbidden') };
  const d = readyDeclaration();
  const db = createServerClient();
  if (!d || !(await isFeatureEnabled('health_declaration', c.athleteId, db))) return { denied: off() };
  return { denied: null, db, version: d.version };
}

/** Active members who are adults, or (`missing`) whose birth date is not known. Throws when it is not known who is an under-21 member. */
async function people(db: Db, today: string): Promise<{ adults: Member[]; missing: Member[] }> {
  const youth = await youthAthleteIds(db as never);
  if (youth.failed) throw Object.assign(new Error('youth not read'), { code: 'youth_unread' });
  const members = await fetchAllRows<Member>((from, to) =>
    db.from('athletes').select(MEMBER_COLUMNS).eq('status', 'active').order('id').range(from, to));
  const asked = members.filter((m) => m.approved !== false && !youth.ids.has(m.id));
  return { adults: asked.filter((m) => ageGate(m.birth_date, today) === 'adult'), missing: asked.filter((m) => ageGate(m.birth_date, today) === 'birth_date_missing') };
}

/** Who may be reminded. */
export const reminderMembers = async (db: Db, today: string): Promise<Set<string>> => new Set((await people(db, today)).adults.map((m) => m.id));

type Newest = StatusRow & { reminded_at: string | null; id: string; athlete_id: string; signed_at: string };
/** Everybody's newest signature. Neither the answers nor the text are read. */
export async function newestOfAll(db: Db): Promise<Map<string, Newest>> {
  const rows = await fetchAllRows<Newest>((from, to) =>
    db.from(HEALTH_DECLARATIONS_TABLE).select('id, athlete_id, version, outcome, valid_until, reviewed_at, approval, reminded_at, signed_at').order('id').range(from, to));
  const out = new Map<string, Newest>();
  for (const r of rows) {
    const seen = out.get(r.athlete_id);
    if (!seen || seen.signed_at < r.signed_at) out.set(r.athlete_id, r);
  }
  return out;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'he');

export interface ManagerRow { athleteId: string; name: string; status: DeclarationStatus | 'birth_date_missing'; validUntil: string | null; signedAt: string | null; version: number | null }

/**
 * Everybody whose answers the caller may read, with a status. No answer, and not why a form waits (that tells it): those are opened one
 * person at a time. `notShown`: how many of theirs are left out because they are under 21 or have no birth date.
 */
export async function managerList(caller: Who): Promise<Response> {
  const scope = readerScope(caller);
  // A session of nobody in particular (the shared staff password) reads no list, whatever its role.
  if (!scope || !caller.athleteId) return notForYou();
  const o = await open(caller);
  if (o.denied) return o.denied;
  const today = israelDay(new Date());
  const [{ adults, missing }, signed, own] = await Promise.all([people(o.db, today), newestOfAll(o.db), ownTrainees(caller, o.db)]);
  const undated = new Set(missing.map((m) => m.id));
  const over = [...adults, ...missing].filter((m) => scope === 'club' || (m.is_academy === true && (scope === 'academy' || own.has(m.id))));
  const shown = over.filter((m) => mayReadAnswers(caller, own, m, today));
  const list: ManagerRow[] = shown.map((m) => {
    if (undated.has(m.id)) return { athleteId: m.id, name: m.name ?? '', status: 'birth_date_missing', validUntil: null, signedAt: null, version: null };
    const r = signed.get(m.id);
    return { athleteId: m.id, name: m.name ?? '', status: managerStatusOf(r, o.version, today).status, validUntil: r?.valid_until ?? null, signedAt: r?.signed_at ?? null, version: r?.version ?? null };
  });
  return Response.json({ version: o.version, scope, notShown: over.length - shown.length, members: list.sort(byName) }, { headers: NO_STORE });
}

/**
 * For a coach: who is in check, whatever the reason, and for an academy coach also who of their own did not fill it in (never signed, the
 * text changed, or two years went by). A name and an id, nothing else.
 */
export async function coachList(caller: Who): Promise<Response> {
  if (!isCoach(caller) || !caller.athleteId) return apiError(403, 'Only for coaches', 'staff_required');
  const o = await open(caller);
  if (o.denied) return o.denied;
  const today = israelDay(new Date());
  const [{ adults }, signed, mine] = await Promise.all([
    people(o.db, today), newestOfAll(o.db), traineeIdsOfCoach(o.db, caller.athleteId, { orThrow: true }).then((ids) => new Set(ids)),
  ]);
  const club = hasRole(caller, 'coach');
  const inCheck = adults
    .filter((m) => m.id !== caller.athleteId && (mine.has(m.id) || (club && m.is_academy !== true)))
    .filter((m) => managerStatusOf(signed.get(m.id), o.version, today).status === 'in_review')
    .map((m) => ({ athleteId: m.id, name: m.name ?? '' }));
  const notFilled = adults
    .filter((m) => hasRole(caller, 'academy_coach') && mine.has(m.id) && mayReadAnswers(caller, mine, m, today))
    .filter((m) => ['missing', 'expired'].includes(managerStatusOf(signed.get(m.id), o.version, today).status))
    .map((m) => ({ athleteId: m.id, name: m.name ?? '' }));
  return Response.json({ inCheck: inCheck.sort(byName), notFilled: notFilled.sort(byName) }, { headers: NO_STORE });
}

/** One person's newest declaration for whoever may read it (or mark it), or the answer that refuses. "Not yours" and "no such" are one answer. */
async function managerFinds(caller: Who, athleteId: string, to: 'read' | 'review') {
  if (!caller.athleteId || !readsSomebodysAnswers(caller) || (to === 'review' && !caller.isSuperUser && !hasRole(caller, 'academy_manager'))) return { denied: notForYou() } as const;
  const o = await open(caller);
  if (o.denied) return o;
  const today = israelDay(new Date());
  const [{ adults }, own] = await Promise.all([people(o.db, today), ownTrainees(caller, o.db)]);
  const member = adults.find((m) => m.id === athleteId);
  if (!member || !mayReadAnswers(caller, own, member, today) || (to === 'review' && !mayReview(caller, member))) return { denied: off() } as const;
  // The list of under-21 members above may be a minute old.
  if ((await u21Among(o.db, [athleteId])).has(athleteId)) return { denied: off() } as const;
  const row = await newestSignature(o.db, athleteId);
  if (!row) return { denied: off() } as const;
  return { denied: null, db: o.db, member, row, ...managerStatusOf(row, o.version, today) } as const;
}

/** The same, to show what is in it. The opening is written first: not written = not shown. */
async function managerOpens(caller: Who, athleteId: string, what: 'answers' | 'signature' | 'pdf') {
  const m = await managerFinds(caller, athleteId, 'read');
  if (m.denied) return m;
  const { error } = await m.db.from(OPENS_TABLE).insert({ athlete_id: athleteId, declaration_id: m.row.id, opened_by: caller.athleteId, what, opened_at: new Date().toISOString() });
  if (error) throw error;
  return m;
}

export async function managerRead(caller: Who, athleteId: string): Promise<Response> {
  const m = await managerOpens(caller, athleteId, 'answers');
  if (m.denied) return m.denied;
  const { row } = m;
  return Response.json({
    athleteId, name: m.member.name ?? '', status: m.status, reason: m.reason, validUntil: row.valid_until, reviewedAt: row.reviewed_at ?? null, mayReview: mayReview(caller, m.member),
    signed: { id: row.id, version: row.version, hash: row.text_sha256, name: row.full_name, at: row.signed_at, text: row.text, answers: row.answers, approval: row.approval ?? null, files: { pdf: !!row.pdf_path, signature: !!row.signature_path } },
  }, { headers: NO_STORE });
}

export async function managerFile(caller: Who, athleteId: string, kind: FileKind): Promise<Response> {
  const m = await managerOpens(caller, athleteId, kind);
  if (m.denied) return m.denied;
  const path = kind === 'pdf' ? m.row.pdf_path : m.row.signature_path;
  return path ? Response.json(await fileLink(m.db, path, kind), { headers: NO_STORE }) : off();
}

/** "Looked at", by the owner or the academy manager. Only the signature the manager had in front of them: one that came since still waits. */
export async function managerReviews(caller: Who, athleteId: string, declarationId: unknown): Promise<Response> {
  const m = await managerFinds(caller, athleteId, 'review');
  if (m.denied) return m.denied;
  if (m.row.id !== declarationId) return apiError(409, 'Signed again since', 'conflict');
  const { error } = await m.db.from(HEALTH_DECLARATIONS_TABLE)
    .update({ reviewed_at: new Date().toISOString(), reviewed_by: caller.athleteId }).eq('id', m.row.id).is('reviewed_at', null);
  if (error) throw error;
  const after = await managerFinds(caller, athleteId, 'review');
  return after.denied ?? Response.json({ status: after.status, reason: after.reason }, { headers: NO_STORE });
}
