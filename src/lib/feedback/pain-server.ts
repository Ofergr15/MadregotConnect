import type { SupabaseClient } from '@supabase/supabase-js';
import { openFrom } from '@/lib/academy/coach-cover';
import { coveringFrom, withCoverers, type At, type CoverTo } from '@/lib/academy/coach-cover-server';
import { coachIdsByTrainee, coachIdsOf } from '@/lib/academy/trainee-coaches';
import { academyManagerAthleteIds } from '@/lib/academy/thread-server';
import { academyMembership, adminRecipientIds, isFixtureEmail } from '@/lib/notifications/feedback-recipients';
import { rolesForKind } from '@/lib/notifications/routing';
import { notifyOnce, type Once } from '@/lib/notifications/once';
import { neutralReportCopy, painReportCopy } from '@/lib/notifications/copy';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { neutralPainWords } from './pain-relations';
import { PAIN_AREA_HE, isSevere, resolvePainRecipients, staffMaySeePain, type PainArea } from './pain';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { swallowAs } from '@/lib/errors/swallowed';
import { nameOr } from '@/lib/notifications/catalog';
import { neutralPainReportCopy } from '@/lib/notifications/neutral-push';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const PAIN_SELECT =
  'id, athlete_id, area, side, severity, since, effect, note, activity_id, status, resolved_by, created_at, edited_at, withdrawn_at, resolved_at, seen_at, seen_by, last_followup_on, escalated_at';

export interface PainRow {
  id: string; athlete_id: string; area: string; side: string | null; severity: number; since: string;
  effect: string; note: string | null; activity_id: string | null; status: 'open' | 'resolved' | 'withdrawn';
  resolved_by: string | null; created_at: string; edited_at: string | null; withdrawn_at: string | null;
  resolved_at: string | null; seen_at: string | null; seen_by: string | null; last_followup_on: string | null;
  escalated_at: string | null;
}

/** A read that failed is tried again after these waits, but no new try starts later than AGAIN_WITHIN_MS after the first. */
const AGAIN_AFTER_MS = [200, 600];
const AGAIN_WITHIN_MS = 5_000;

async function readAgain<T>(read: () => Promise<T>): Promise<T> {
  const start = Date.now();
  for (const wait of AGAIN_AFTER_MS) {
    try {
      return await read();
    } catch (err) {
      if (Date.now() - start > AGAIN_WITHIN_MS) throw err;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
  return read();
}

/**
 * Facts → ids. Every read is best-effort; a failed source costs only itself. When it is not known
 * whether the runner is an academy trainee, only the admins are told: they may see it either way.
 *
 * `onUnread` is for an alert that goes out once: a source that failed is read again first, and one
 * that still fails is named to it, because somebody may be missing from the ids.
 * `at`: when what is told was written; whoever covers hears only of what came in their days (coach-cover-server.ts). Left out: now.
 */
export async function painRecipientIds(db: Db, runnerId: string, opts: { onUnread?: (source: string) => void; at?: At } = {}): Promise<{ ids: string[]; isAcademy: boolean; /** Who of them hears only by a cover, to which day. */ coverTo?: CoverTo }> {
  const { onUnread } = opts;
  /** `mustRead` throws when the read failed; `anyway` takes what there is. */
  const source = <T>(name: string, mustRead: () => Promise<T>, anyway: () => Promise<T>): Promise<T> =>
    onUnread ? readAgain(mustRead).catch(() => { onUnread(name); return anyway(); }) : anyway();
  const routedRead = () => source<string[] | null>('routing', async () => {
    let failed = false;
    const roles = await rolesForKind('pain_report', db, () => { failed = true; });
    if (failed) throw new Error('routing not read');
    return roles;
  }, () => rolesForKind('pain_report', db).catch(() => null));

  const isAcademy = await source<boolean | null>('membership', async () => {
    const member = await academyMembership(db, runnerId);
    if (member === null) throw new Error('membership not read');
    return member;
  }, () => academyMembership(db, runnerId));
  if (isAcademy === null) {
    const [admins, routed] = await Promise.all([adminRecipientIds(db, onUnread && (() => onUnread('admins'))), routedRead()]);
    return { ids: routed && !routed.length ? [] : admins.filter((id) => id !== runnerId), isAcademy: false };
  }
  const [{ ids: academyCoaches, coverTo }, managers, routedRoles] = await Promise.all([
    isAcademy
      ? source('coaches', () => coachIdsOf(db, runnerId, undefined, { orThrow: true }), () => coachIdsOf(db, runnerId).catch(() => [] as string[]))
        .then((ids) => withCoverers(db, runnerId, ids, opts.at))
      : Promise.resolve({ ids: [] as string[], coverTo: new Map() as CoverTo }),
    isAcademy
      ? source('managers', () => academyManagerAthleteIds(db, { strict: true }), () => academyManagerAthleteIds(db))
      : Promise.resolve([] as string[]),
    routedRead(),
  ]);
  let clubCoaches: string[] = [];
  if (!isAcademy) {
    const none = { data: [], error: { message: 'read threw' } };
    const coachRows = async (mustRead: boolean) => {
      const [p, e] = await Promise.all([
        Promise.resolve().then(() => db.from('athletes').select('id, email, status').eq('role', 'coach')).catch(() => none),
        Promise.resolve().then(() => db.from('athletes').select('id, email, status').contains('extra_roles', ['coach'])).catch(() => none),
      ]);
      for (const { error } of [p, e]) if (mustRead && error && !isSchemaMissing(error)) throw error;
      return [...(p.error ? [] : p.data || []), ...(e.error ? [] : e.data || [])] as Array<{ id: string; email: string | null; status?: string | null }>;
    };
    const rows = await source('coaches', () => coachRows(true), () => coachRows(false));
    clubCoaches = rows.filter((r) => !isFixtureEmail(r.email) && (r.status ?? 'active') === 'active').map((r) => r.id);
  }
  const candidates = [...new Set([...academyCoaches, ...managers, ...clubCoaches])];
  const rolesOf: Record<string, string[]> = {};
  if (candidates.length) {
    const roleRows = async (mustRead: boolean) => {
      const { data, error } = await db.from('athletes').select('id, role, extra_roles').in('id', candidates);
      if (mustRead && error && !isSchemaMissing(error)) throw error;
      return (data || []) as Array<{ id: string; role: string | null; extra_roles?: string[] | null }>;
    };
    for (const r of await source('roles', () => roleRows(true), () => roleRows(false))) {
      rolesOf[r.id] = [r.role || '', ...(r.extra_roles || [])].filter(Boolean);
    }
  }
  return {
    ids: resolvePainRecipients({ runnerId, isAcademy, academyCoaches, managers, clubCoaches, rolesOf, routedRoles }),
    isAcademy,
    ...(coverTo.size ? { coverTo } : {}),
  };
}

/** Names for the privacy line ("רק נועה ואלדר יראו"), straight from the resolver. */
export async function painRecipientNames(db: Db, runnerId: string): Promise<string[]> {
  const { ids } = await painRecipientIds(db, runnerId);
  if (!ids.length) return [];
  const { data } = await db.from('athletes').select('id, name').in('id', ids);
  return ((data || []) as Array<{ name: string | null }>).map((r) => r.name || '').filter(Boolean);
}

/**
 * Immediate, never digested. One notifyAthlete per recipient — never notifyStaff, which widens.
 * It goes out once and nothing sends it later, so a failed read is tried again before the send. Whoever is
 * known by then is told; the log says which read failed and for which report, with nothing about the pain.
 */
export async function sendPainAlert(db: Db, row: Pick<PainRow, 'athlete_id' | 'area' | 'severity' | 'effect' | 'id'> & { created_at?: string }, once: Once | null = null): Promise<number> {
  const unread: string[] = [];
  try {
    const [{ ids, coverTo }, { data: athlete }] = await Promise.all([
      painRecipientIds(db, row.athlete_id, { onUnread: (source) => unread.push(source), at: row.created_at }),
      db.from('athletes').select('name, avatar_url').eq('id', row.athlete_id).maybeSingle(),
    ]);
    if (unread.length) console.error(`[pain] report ${row.id}: somebody may not be told, not read: ${unread.join(', ')}`);
    const neutral = await neutralPainWords(db, ids, row.athlete_id);
    await Promise.all(ids.map((id) => notifyOnce({
      athleteId: id,
      kind: 'pain_report',
      url: `/coach/pain/${row.id}`,
      tag: `pain-${row.id}`,
      category: 'management',
      actorAthleteId: row.athlete_id,
      ...(coverTo?.has(id) ? { coverTo: coverTo.get(id) } : {}),
      ...(neutral.has(id) ? { hideActor: true } : {}),
      icon: neutral.has(id) ? undefined : athlete?.avatar_url?.trim() || undefined,
      copy: (locale) => neutral.has(id) ? neutralReportCopy(locale) : painReportCopy(locale, { athleteName: nameOr(locale, athlete?.name, 'fallback.clubMember'), severe: isSevere(row) }),
      pushCopy: neutral.has(id) ? undefined : (locale) => neutralPainReportCopy(locale, { name: nameOr(locale, athlete?.name, 'fallback.clubMember') }),
    }, once).catch(swallowAs('feedback.pain.notify', null))));
    return ids.length;
  } catch (err) {
    console.error(`[pain] report ${row.id}: nobody was told:`, (err as { code?: string } | null)?.code ?? (err as Error)?.name);
    return 0;
  }
}

const seesAllPain = (caller: VerifiedCaller) => caller.isSuperUser || (caller.roles ?? [caller.role]).includes('admin');

/**
 * May this verified caller read / answer this runner's pain? Owner always; admins without a read;
 * other staff by scope. `cover`: also whoever covers for the trainee's coach today (lib/academy/coach-cover-server.ts), only
 * where a pain alert opens: the report, its list and the answers of a run. `at` is when the thing asked about was written:
 * before the cover began, or not known, is a no. Not knowing whose runner it is (a failed read, no such row) is a no.
 */
export async function callerMaySeePain(db: Db, caller: VerifiedCaller, runnerId: string, opts: { cover?: { at: string | null | undefined } } = {}): Promise<'owner' | 'staff' | null> {
  // In "view as" the caller's id is the viewed person's: their pain is not the reader's own.
  if (viewingOwnOf(caller, runnerId)) return null;
  if (caller.athleteId && caller.athleteId === runnerId) return 'owner';
  if (!caller.isStaff && !caller.isSuperUser) return null;
  if (seesAllPain(caller)) return 'staff';
  const isAcademy = await academyMembership(db, runnerId);
  if (isAcademy === null) return null;
  let academyCoachIds = isAcademy ? await coachIdsOf(db, runnerId).catch(() => [] as string[]) : [];
  if (opts.cover) academyCoachIds = (await withCoverers(db, runnerId, academyCoachIds, opts.cover.at ?? null)).ids;
  const roles = caller.roles ?? [caller.role];
  return staffMaySeePain({ athleteId: caller.athleteId, isSuperUser: caller.isSuperUser, roles }, { isAcademy, academyCoachIds })
    ? 'staff' : null;
}

/**
 * callerMaySeePain for many runners at once, for the staff list (T112). The list asked
 * callerMaySeePain once per report — an athletes read (plus a coach-links read for an
 * academy runner) per row, 200+ round trips for one page. This reads the runners in ONE
 * `.in()` query and the academy ones' coaches in one batch, then applies the same rule
 * (staffMaySeePain) to each. Returns the runners the caller sees AS STAFF; the caller's
 * own id is never in it ('owner', not 'staff' — the staff list has always left it out).
 * A runner the read did not return is not known, so nobody but an admin sees them.
 */
export async function runnersCallerSeesAsStaff(db: Db, caller: VerifiedCaller, runnerIds: string[]): Promise<Set<string>> {
  return new Set((await runnersSeenFrom(db, caller, runnerIds)).keys());
}

/** The same, each with the moment (ms) it is open from: null = all of it. `cover`: and whom the caller covers today, from its first day on (`openFrom`); `coverTo` is filled with the last day of each. */
export async function runnersSeenFrom(db: Db, caller: VerifiedCaller, runnerIds: string[], opts: { cover?: boolean; coverTo?: Map<string, string> } = {}): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (!caller.isStaff && !caller.isSuperUser) return out;
  const ids = [...new Set(runnerIds)].filter((id) => id && id !== caller.athleteId);
  if (!ids.length) return out;
  if (seesAllPain(caller)) return new Map(ids.map((id) => [id, null]));
  const { data, error } = await db.from('athletes').select('id, is_academy').in('id', ids);
  if (error) throw error;
  const rows = (data || []) as Array<{ id: string; is_academy: boolean | null }>;
  const known = new Set(rows.map((r) => r.id));
  const academy = new Set(rows.filter((r) => r.is_academy).map((r) => r.id));
  const coaches = academy.size ? await coachIdsByTrainee(db, [...academy]).catch(() => new Map<string, string[]>()) : new Map<string, string[]>();
  const roles = caller.roles ?? [caller.role];
  // Only an academy coach can be covering (whoMayCover), so nobody else needs it read.
  const covering = opts.cover && academy.size && roles.includes('academy_coach') ? await coveringFrom(db, caller.athleteId, coaches) : null;
  for (const id of ids) {
    if (!known.has(id)) continue;
    const isAcademy = academy.has(id);
    if (staffMaySeePain({ athleteId: caller.athleteId, isSuperUser: caller.isSuperUser, roles }, { isAcademy, academyCoachIds: isAcademy ? coaches.get(id) ?? [] : [] })) out.set(id, null);
    else if (covering?.has(id)) { out.set(id, covering.get(id)!.from); opts.coverTo?.set(id, covering.get(id)!.to); }
  }
  return out;
}

/**
 * Whose pain this staff caller may see, for a route that answers about many runners: at most
 * three reads whatever their number, none for an admin. The caller's own is theirs. A failed
 * read hides, it never shows: the rest of the answer must not fail over it.
 * With `cover` the question says when the thing was written (`at`): without it, whoever only covers does not see it.
 */
export async function painEyes(db: Db, caller: VerifiedCaller, runnerIds: string[], opts: { cover?: boolean } = {}): Promise<(id: string | null | undefined, at?: string | null) => boolean> {
  if (seesAllPain(caller)) return (id) => !viewingOwnOf(caller, id);
  const seen = await runnersSeenFrom(db, caller, runnerIds, opts).catch((err: unknown) => {
    console.error('[pain] scope unreadable, pain hidden:', (err as { code?: string } | null)?.code ?? (err as Error)?.name);
    return new Map<string, number | null>();
  });
  return (id, at) => !!id && !viewingOwnOf(caller, id) && (id === caller.athleteId || (seen.has(id) && openFrom(seen.get(id), at)));
}

/**
 * Of these staff, who may see this runner's pain: for an alert that goes by role or by name and
 * says "pain". An unreadable fact leaves out whoever depends on it. `at` as in painRecipientIds.
 * `coverTo` is filled with who covers for a coach of this runner, for the inbox rows of the same send.
 */
export async function staffWhoMaySeePain(db: Db, staffIds: string[], runnerId: string, onFailedRead?: () => void, at?: At, coverTo?: Map<string, string | null>): Promise<string[]> {
  if (!staffIds.length) return [];
  const [membership, { data, error }] = await Promise.all([
    academyMembership(db, runnerId),
    db.from('athletes').select('id, email, role, extra_roles, is_super_user').in('id', staffIds),
  ]);
  if (error) console.error('[pain] staff roles unreadable:', error.code);
  if (error || membership === null) onFailedRead?.();
  const coaches = membership ? await withCoverers(db, runnerId, await coachIdsOf(db, runnerId).catch(() => [] as string[]), at) : null;
  const academyCoachIds = coaches?.ids ?? [];
  if (coverTo) for (const [id, day] of coaches?.coverTo ?? []) coverTo.set(id, day);
  return ((data || []) as Array<{ id: string; email?: string | null; role: string | null; extra_roles?: string[] | null; is_super_user?: boolean | null }>)
    .filter((r) => {
      const roles = [r.role || '', ...(r.extra_roles || [])];
      if (r.is_super_user || r.email === SUPER_USER_EMAIL || roles.includes('admin')) return true;
      return membership !== null && staffMaySeePain({ athleteId: r.id, isSuperUser: false, roles }, { isAcademy: membership, academyCoachIds });
    })
    .map((r) => r.id);
}

/**
 * Report + check-ins + thread, shaped for both sides. `missing` names a part that was not read (R119-04): its empty
 * list is then not "nobody answered". The report itself still opens. Absent when all was read.
 */
export async function painDetail(db: Db, row: PainRow, viewerId: string | null) {
  const [checkinsRes, messagesRes] = await Promise.all([
    db.from('pain_checkins').select('id, trend, severity, created_at').eq('report_id', row.id).order('created_at'),
    db.from('pain_report_messages').select('id, sender_id, from_staff, body, created_at').eq('report_id', row.id).order('created_at'),
  ]);
  const { data: checkins } = checkinsRes;
  const { data: messages } = messagesRes;
  const missing = ([['checkins', checkinsRes.error], ['messages', messagesRes.error]] as const)
    .flatMap(([part, error]) => (error && !isSchemaMissing(error) ? [part] : []));
  if (missing.length) console.error('[pain] thread parts not read:', missing.join(', '));
  const senderIds = [...new Set(((messages || []) as Array<{ sender_id: string }>).map((m) => m.sender_id))];
  const names = new Map<string, string>();
  if (senderIds.length) {
    const { data } = await db.from('athletes').select('id, name').in('id', senderIds);
    for (const a of (data || []) as Array<{ id: string; name: string }>) names.set(a.id, a.name);
  }
  return {
    ...shapePain(row),
    checkins: ((checkins || []) as Array<{ id: string; trend: string; severity: number | null; created_at: string }>).map((c) => ({
      id: c.id, trend: c.trend, severity: c.severity, createdAt: c.created_at,
    })),
    messages: ((messages || []) as Array<{ id: string; sender_id: string; from_staff: boolean; body: string; created_at: string }>).map((m) => ({
      id: m.id, body: m.body, createdAt: m.created_at, fromStaff: m.from_staff,
      senderName: names.get(m.sender_id) ?? null, isMine: !!viewerId && m.sender_id === viewerId,
    })),
    ...(missing.length ? { missing } : {}),
  };
}

export function shapePain(r: PainRow) {
  return {
    id: r.id, athleteId: r.athlete_id, area: r.area, areaLabel: PAIN_AREA_HE[r.area as PainArea] ?? r.area,
    side: r.side, severity: r.severity, since: r.since, effect: r.effect, note: r.note, activityId: r.activity_id,
    status: r.status, resolvedBy: r.resolved_by, createdAt: r.created_at, editedAt: r.edited_at,
    withdrawnAt: r.withdrawn_at, resolvedAt: r.resolved_at, seenAt: r.seen_at, severe: isSevere(r),
  };
}
