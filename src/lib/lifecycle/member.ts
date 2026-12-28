import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { neverLetIn } from '@/lib/admin/not-let-in';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { SOFT_REMOVED } from '@/lib/admin/purge-athlete';
import { easyWeekEnds } from '@/lib/plans/easy-week-end';
import { endChatSession } from '@/lib/stream/end-chat';
import { releaseBeforeLeaving } from '@/lib/academy/release-trainees';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isProtectedEmail } from '@/lib/constants';
import { forgetEveningMember } from '@/lib/evening-map/store';
import { logCode } from '@/lib/log-code';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { leaveScope, mayHandleLeave } from './access';
import { EVENTS_TABLE, addEvent, currentLeave, openUndo, readEvents, sameInstant, type LifecycleEvent } from './events';
import { NOTE_MAX, isCanReturn, isIsoDate, isLeaveReasonCode, type CanReturn, type LeaveReasonCode } from './reasons';
import { israelDateOf } from './tenure';

// What can be done about one member's leave: record it, cancel it within 7 days, bring them back later, correct the reason.
// The database row of the member is written once per action, and only while it is still the row that was read.
// Nobody is told anything, and no row about the member is erased.

type Db = ReturnType<typeof createServerClient>;

export interface Member {
  id: string; email: string | null; role: string | null; extra_roles?: string[] | null; is_super_user: boolean | null;
  status: string | null; approved: boolean | null; removed_at: string | null; created_at: string | null; approved_at: string | null;
  is_academy: boolean | null; academy_joined_on: string | null; birth_date: string | null; is_youth?: boolean | null;
  availability: string | null; availability_set_by: string | null; availability_since: string | null; academy_pause_reason: unknown;
}
const COLS = 'id, email, role, extra_roles, is_super_user, status, approved, removed_at, created_at, approved_at, is_academy, academy_joined_on, birth_date, availability, availability_set_by, availability_since, academy_pause_reason';

export async function readMember(db: Db, id: string): Promise<Member | null> {
  const read = (cols: string) => db.from('athletes').select(cols).eq('id', id).maybeSingle();
  let { data, error } = await read(`${COLS}, is_youth`);
  if (isMissingColumn(error, 'is_youth')) ({ data, error } = await read(COLS)); // no under-21 marks in this database
  if (error) throw error;
  return data as unknown as Member | null;
}

export class Refused extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
const no = (status: number, code: string): never => { throw new Refused(status, code); };

export interface LeaveBody { reason?: unknown; note?: unknown; effectiveOn?: unknown; canReturn?: unknown; returnAfter?: unknown }
interface Said { reason: LeaveReasonCode | null; note: string | null; canReturn: CanReturn | null; returnAfter: string | null; effectiveOn: string | null }

const yearsFrom = (d: string, n: number) => `${Number(d.slice(0, 4)) + n}${d.slice(4)}`;

export function readNote(x: unknown): string | null {
  if (x == null) return null;
  if (typeof x !== 'string' || x.length > NOTE_MAX) return no(400, 'bad_note');
  return x.trim() || null;
}

function readSaid(b: LeaveBody, today: string): Said {
  if (b.reason != null && !isLeaveReasonCode(b.reason)) no(400, 'bad_reason');
  if (b.canReturn != null && !isCanReturn(b.canReturn)) no(400, 'bad_can_return');
  const day = b.effectiveOn ?? null;
  // The form goes back two years, and a leave is never in the future.
  if (day !== null && (!isIsoDate(day) || day > today || day < yearsFrom(today, -2))) no(400, 'bad_effective_on');
  const after = b.returnAfter ?? null;
  if (after !== null && (!isIsoDate(after) || after <= today || after > yearsFrom(today, 2))) no(400, 'bad_return_after');
  return {
    reason: (b.reason ?? null) as LeaveReasonCode | null, note: readNote(b.note), canReturn: (b.canReturn ?? null) as CanReturn | null,
    returnAfter: after as string | null, effectiveOn: day as string | null,
  };
}
const mayAskAgain = (c: CanReturn | null) => c === 'yes' || c === 'maybe';

const rolesOf = (m: Member) => heldRoles(m.role, m.extra_roles);

/** Rows nobody changes from here: an admin and the protected addresses; and a staff member, except by an admin. */
export function isProtected(caller: VerifiedCaller, m: Member): boolean {
  if (rolesOf(m).includes('admin') || m.is_super_user || isProtectedEmail(m.email)) return true;
  return leaveScope(caller) === 'academy' && !isAdminCaller(caller) && holdsStaffRole(rolesOf(m));
}

/** The caller may read why this member left, and the member is one a leave is kept about. */
export const seesLeave = (caller: VerifiedCaller, m: Member) => mayHandleLeave(caller, m) && !isUnder21(m);

/**
 * Who may be recorded as somebody who left, or brought back from here. Whoever holds a staff role is not: a leave would
 * release their trainees, and coming back would give the role back by itself. The roles screen takes it off first.
 * Under 21: not decided, so nothing is kept about them (they are taken out on the people screen, as today).
 */
function checkLeave(caller: VerifiedCaller, m: Member) {
  if (!leaveScope(caller)) no(403, 'admin_required');
  if (!mayHandleLeave(caller, m)) no(403, 'academy_only');
  if (hasDeletedAddress(m)) no(409, 'deleted_account');
  if (holdsStaffRole(rolesOf(m))) no(403, 'staff_role');
  if (neverLetIn(m)) no(403, 'not_a_member');
  if (isUnder21(m)) no(403, 'not_here');
}

/** The write lands only on the row that was read: a deletion, a removal or a return in between matches nothing. */
async function writeAsRead(db: Db, m: Member, patch: Record<string, unknown>): Promise<boolean> {
  let q = db.from('athletes').update(patch).eq('id', m.id);
  q = m.status === null ? q.is('status', null) : q.eq('status', m.status);
  q = m.email === null ? q.is('email', null) : q.eq('email', m.email);
  q = m.removed_at === null ? q.is('removed_at', null) : q.eq('removed_at', m.removed_at);
  const { data, error } = await q.select('id');
  if (error) throw error;
  return !!data?.length;
}

export interface Done { event: LifecycleEvent | null; needsWatchReconnect?: true }

export async function recordLeave(db: Db, caller: VerifiedCaller, m: Member, body: LeaveBody): Promise<Done> {
  checkLeave(caller, m);
  const today = israelToday();
  const said = readSaid(body, today);
  if (said.returnAfter && !mayAskAgain(said.canReturn)) no(400, 'bad_return_after');
  if (m.status === REMOVED_STATUS) no(409, 'already_left');
  if ((await readEvents(db, m.id)) === null) no(503, 'migration_pending');
  const stop = await releaseBeforeLeaving(db, { id: m.id }, caller.athleteId);
  if (stop) no(500, stop.code);

  const day = said.effectiveOn ?? today;
  const removedAt = day < today ? `${day}T10:00:00.000Z` : new Date().toISOString();
  // What was typed first, then the member: it counts only once the member carries this very date, so nobody is ever out
  // with their reason lost, and a leave that did not happen says nothing.
  const event = await addEvent(db, {
    athlete_id: m.id, kind: 'left', reason: said.reason, note: said.note, can_return: said.canReturn, return_after: said.returnAfter,
    effective_on: day, removed_at: removedAt, from_status: m.status, by_athlete_id: caller.athleteId,
  });
  const endEasy = await easyWeekEnds(db, m.id, caller.athleteId);
  let written = false;
  let failure: unknown = null;
  try {
    written = await writeAsRead(db, m, { ...SOFT_REMOVED, removed_at: removedAt });
  } catch (err) {
    failure = err;
    // The answer was lost, not necessarily the write.
    const now = await readMember(db, m.id).catch(() => undefined);
    if (now === undefined) throw err;
    written = now?.status === REMOVED_STATUS && sameInstant(now.removed_at, removedAt);
  }
  if (!written) {
    const { error } = await db.from(EVENTS_TABLE).update({ voided_at: new Date().toISOString() }).eq('id', event.id);
    if (error) console.error('[lifecycle] a leave that did not happen stays in the history:', logCode(error));
    if (failure) throw failure;
    no(409, 'changed');
  }
  await endEasy();
  const push = await db.from('push_subscriptions').delete().eq('athlete_id', m.id);
  if (push.error) console.error('[lifecycle] devices not disconnected:', logCode(push.error));
  await forgetEveningMember(db, m.id);
  await endChatSession(m.id, db); // best effort, logged there
  return { event };
}

/** `undo`: as if they had not left. `returned`: back now, with the leave kept in their history. */
export async function bringBack(db: Db, caller: VerifiedCaller, m: Member, action: 'undo' | 'returned'): Promise<Done> {
  checkLeave(caller, m);
  if (m.status !== REMOVED_STATUS) no(409, 'not_left');
  const events = await readEvents(db, m.id);
  if (events === null) return no(503, 'migration_pending');
  // Whom an admin took out only an admin brings back.
  if (action === 'returned' && leaveScope(caller) !== 'club' && !currentLeave(events, m.removed_at)?.left) no(409, 'not_left');
  let status = 'active';
  if (action === 'undo') {
    const left = currentLeave(events, m.removed_at)?.left;
    if (!left) return no(409, 'nothing_to_undo');
    if (!openUndo(events, m.removed_at)) no(409, 'undo_expired');
    status = left.from_status === 'invited' || left.from_status === 'disconnected' ? left.from_status : 'active';
  }
  if (!(await writeAsRead(db, m, { status, removed_at: null }))) no(409, 'changed');
  // One that did not end when they left.
  await (await easyWeekEnds(db, m.id, caller.athleteId))();
  return { event: await noted(db, { athlete_id: m.id, kind: action === 'undo' ? 'undone' : 'returned', by_athlete_id: caller.athleteId }), needsWatchReconnect: true };
}

/** Complete or correct what is known about why they left. The earlier row stays in the history. */
export async function editLeave(db: Db, caller: VerifiedCaller, m: Member, body: LeaveBody): Promise<Done> {
  checkLeave(caller, m);
  const said = readSaid({ ...body, effectiveOn: undefined }, israelToday());
  if (m.status !== REMOVED_STATUS || !m.removed_at) return no(409, 'not_left');
  if (!['reason', 'note', 'canReturn', 'returnAfter'].some((k) => k in body)) no(400, 'nothing_to_change');
  const events = await readEvents(db, m.id);
  if (events === null) return no(503, 'migration_pending');
  // A field that was not sent keeps its value.
  const was = currentLeave(events, m.removed_at)?.details;
  const canReturn = 'canReturn' in body ? said.canReturn : was?.can_return ?? null;
  if (said.returnAfter && !mayAskAgain(canReturn)) no(400, 'bad_return_after');
  return {
    event: await addEvent(db, {
      athlete_id: m.id, kind: 'reason_edited', reason: said.reason ?? was?.reason ?? null, note: 'note' in body ? said.note : was?.note ?? null,
      can_return: canReturn, return_after: !mayAskAgain(canReturn) ? null : 'returnAfter' in body ? said.returnAfter : was?.return_after ?? null,
      effective_on: israelDateOf(m.removed_at), removed_at: m.removed_at, by_athlete_id: caller.athleteId,
    }),
  };
}

/** The change stands already: a history row that was not saved is not a failure of it. */
export async function noted(db: Db, e: Parameters<typeof addEvent>[1]): Promise<LifecycleEvent | null> {
  try {
    return await addEvent(db, e);
  } catch (err) {
    console.error('[lifecycle] not in the history:', logCode(err));
    return null;
  }
}
