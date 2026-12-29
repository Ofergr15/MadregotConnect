import type { createServerClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { GRANTABLE_ROLES, grantedRoles, rolesToColumns, type GrantableRole } from '@/lib/auth/roles';
import { isProtectedEmail, isSuperUser } from '@/lib/constants';
import { isCoreRunner } from '@/lib/core-runner';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveClubScope } from '@/lib/features/flags';
import { ENABLEMENT_AUDIT_TABLE, readClubEnablementRows } from '@/lib/features/server';
import { anotherAdmin, keepLastAdmin, LAST_ADMIN } from './last-admin';
import { anotherSuperUser } from './member-status';

type Db = ReturnType<typeof createServerClient>;

/**
 * A role given and taken by a super user alone (item 167, POST /api/admin/super/roles). The route asks who is calling;
 * here are the rules about the person, and the record.
 *
 * The record is a row in `feature_enablement_audit` (migration 191): whom (`scope_id`), held before and after, who, when. Its
 * `feature` is `role:admin`, which is no switch, so no screen of switches lists it. Ids only. Rows are added and never deleted.
 *
 * With `super_user_all_roles` on, the route does the same for the other roles (`role:coach` and so on), and asks more of every change:
 * see `exact`. The two older routes give and take those roles as before, with that switch on too.
 */
export const SUPER_ROLES_SWITCH = 'super_user_roles';
export const ALL_ROLES_SWITCH = 'super_user_all_roles';
const recordOf = (role: GrantableRole) => `role:${role}`;

/** On for the whole club? That row is the super user's alone to set; a row for one person says nothing here. Null: not read. */
export async function superRolesOn(db: Db): Promise<boolean | null> {
  const { rows, failed } = await readClubEnablementRows([SUPER_ROLES_SWITCH], db);
  return failed ? null : resolveClubScope(SUPER_ROLES_SWITCH, rows ?? []);
}

/** Which roles the route gives and takes: each switch on for the whole club. Null: not read. */
export async function rolesOpen(db: Db): Promise<{ admin: boolean; others: boolean } | null> {
  const { rows, failed } = await readClubEnablementRows([SUPER_ROLES_SWITCH, ALL_ROLES_SWITCH], db);
  return failed ? null : { admin: resolveClubScope(SUPER_ROLES_SWITCH, rows ?? []), others: resolveClubScope(ALL_ROLES_SWITCH, rows ?? []) };
}

/** Is the caller a super user on their own row, now? The session's answer can be a minute old. Throws when it can't be read. */
export async function isSuperUserNow(db: Db, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('email, is_super_user, status, approved').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  const row = data as unknown as Pick<Row, 'email' | 'is_super_user' | 'status' | 'approved'> | null;
  return !!row && (isSuperUser(row.email) || (row.is_super_user === true && row.status === 'active' && row.approved !== false));
}

/** For the two older routes, before they give or take admin: null = as always (switch off). On, it is done in the new route only. */
export async function adminRoleElsewhere(db: Db): Promise<NextResponse | null> {
  const on = await superRolesOn(db);
  if (on === false) return null;
  return on
    ? NextResponse.json({ error: 'נתינה והסרה של תפקיד מנהל נעשות רק מחשבון ההרשאות הראשי, עם אישור בשם.', messageEn: 'The admin role is given and taken by a super user only, with the name confirmed.', code: 'use_super_roles' }, { status: 409 })
    : NextResponse.json({ error: 'לא הצלחנו לבדוק. אפשר לנסות שוב.', messageEn: 'This could not be checked. Try again.', code: 'read_failed' }, { status: 503 });
}

/** `exact` (`super_user_all_roles` on): nothing for oneself, giving too, and a row whose roles are not ones we know is left alone. */
export interface RoleChange { athleteId: string; role: GrantableRole; give: boolean; confirmName: string; exact: boolean }
export interface Answer { status: number; body: Record<string, unknown> }
const no = (status: number, code: string, error: string, messageEn: string, more: object = {}): Answer => ({ status, body: { error, messageEn, code, ...more } });

interface Row {
  id: string; name: string | null; email: string | null; role: string | null; extra_roles: string[] | null; status: string | null;
  approved: boolean | null; is_super_user: boolean | null; is_core_runner: boolean | null; is_test_account: boolean | null; is_academy: boolean | null;
}
const COLUMNS = 'id, name, email, role, extra_roles, status, approved, is_super_user, is_core_runner, is_test_account, is_academy';
const COACHING: readonly GrantableRole[] = ['academy_coach', 'academy_manager'];
const MAIN_ROLES: readonly unknown[] = ['admin', 'coach', 'academy_coach', 'runner', 'core_runner', 'academy_user', 'viewer'];
/** Saving writes the whole set, so a role that was not understood would be lost, or taken for "none". None of the three columns can be empty. */
const understood = (row: Row) => MAIN_ROLES.includes(row.role) && typeof row.is_super_user === 'boolean'
  && Array.isArray(row.extra_roles) && row.extra_roles.every((r) => (GRANTABLE_ROLES as readonly unknown[]).includes(r));
const plain = (s: string | null) => (s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');

async function rowOf(db: Db, id: string): Promise<Row | null> {
  const { data, error } = await db.from('athletes').select(COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data as unknown as Row | null;
}

const notActive = (role: GrantableRole): Answer => (role !== 'admin'
  ? no(409, 'not_active', 'אפשר לתת תפקיד רק לחשבון פעיל ומאושר של חבר או חברת מועדון.', 'A role is given only to an active, approved member account.')
  : no(409, 'not_active', 'אפשר לתת תפקיד מנהל רק לחשבון פעיל ומאושר של חבר או חברת מועדון.', 'Admin is given only to an active, approved member account.'));

/** What this person's row or the club forbids. Null: go on. Throws when it can't be read. */
async function refusal(db: Db, caller: { athleteId: string; email: string }, row: Row, change: RoleChange): Promise<Answer | null> {
  if (!plain(row.name) || plain(row.name) !== plain(change.confirmName)) {
    return no(409, 'name_mismatch', 'השם שאושר הוא לא השם של החשבון הזה. שום דבר לא השתנה.', 'The confirmed name is not the name of this account. Nothing was changed.');
  }
  const { role } = change;
  if (change.exact && !understood(row)) return no(409, 'roles_unclear', 'לא ברור אילו תפקידים יש לחשבון הזה. שום דבר לא השתנה.', 'It is not clear which roles this account holds. Nothing was changed.');
  const sameAddress = !!row.email && row.email.trim().toLowerCase() === (caller.email ?? '').trim().toLowerCase();
  const own = row.id === caller.athleteId || sameAddress;
  if (own && change.exact) return no(400, 'yourself', 'אי אפשר לשנות תפקיד לעצמך.', 'You cannot change your own roles.');
  if (change.give) {
    return row.status === 'active' && row.approved !== false && row.is_test_account !== true ? null : notActive(role);
  }
  if (own) return no(400, 'yourself', 'אי אפשר להסיר מעצמך את תפקיד המנהל.', 'You cannot take the admin role from yourself.');
  if (isSuperUser(row.email) || isProtectedEmail(row.email)) return no(403, 'protected', 'ההרשאות של החשבון הזה קבועות בקוד.', 'The rights of this account are set in the code.');
  if (row.is_super_user === true && !(await anotherSuperUser(db, row.id))) {
    return no(400, 'last_super_user', 'אי אפשר להסיר תפקיד מחשבון ההרשאות הראשי האחרון.', 'A role cannot be taken from the last super user.');
  }
  if (role === 'admin' && !(await anotherAdmin(db, row.id))) return { status: 400, body: { ...LAST_ADMIN } };
  // An admin may coach trainees with no coach role. Nobody is left with a coach who cannot open their week: they are moved first.
  // The same for a coaching role that is the only one they coach with.
  const held = grantedRoles(row.role, row.extra_roles);
  const coachesWithIt = role === 'admin' || (COACHING.includes(role) && held.includes(role));
  if (coachesWithIt && !held.some((r) => r !== role && (r === 'admin' || COACHING.includes(r)))) {
    const trainees = (await traineeIdsOfCoach(db, row.id, { orThrow: true })).length;
    if (trainees) return no(409, 'has_trainees', 'יש מתאמנים שמשויכים לחשבון הזה. קודם מעבירים אותם למאמן או מאמנת אחרים.', 'This account coaches trainees. Move them to another coach first.', { trainees });
  }
  return null;
}

/** One line of the record. Throws when it was not written. */
async function record(db: Db, by: string, role: GrantableRole, athleteId: string, previous: boolean, enabled: boolean): Promise<void> {
  const { error } = await db.from(ENABLEMENT_AUDIT_TABLE).insert({
    feature: recordOf(role), scope_type: 'athlete', scope_id: athleteId, enabled, previous, set_by: by, set_by_name: null, set_at: new Date().toISOString(),
  });
  if (error) throw error;
}

/** Gives or takes one role; the others stay. The line is written first: a role never changes without it. Throws when something could not be read. */
export async function changeRole(db: Db, caller: { athleteId: string; email: string }, change: RoleChange): Promise<Answer> {
  const { role } = change;
  const row = await rowOf(db, change.athleteId);
  if (!row) return no(404, 'not_found', 'החשבון לא נמצא.', 'No such account.');
  const refused = await refusal(db, caller, row, change);
  if (refused) return refused;
  const before = grantedRoles(row.role, row.extra_roles);
  if (before.includes(role) === change.give) return { status: 200, body: { success: true, changed: false, athleteId: row.id, roles: before } };

  const columns = rolesToColumns(change.give ? [...before, role] : before.filter((r) => r !== role), row.role);
  // Whoever runs again with no role: a trainee of today is `academy_user`, the core squad `core_runner`. The rule of PUT /api/academy/coaches.
  const next = change.exact && !change.give && columns.role === 'runner'
    ? { ...columns, role: row.is_academy === true ? 'academy_user' : row.is_core_runner === true ? 'core_runner' : 'runner' } : columns;
  // The core squad kept only as the old role value: that value is replaced here, so it goes on as the flag.
  const core = isCoreRunner(row) && row.is_core_runner !== true && next.role !== row.role;
  const held = `{${(row.extra_roles ?? []).join(',')}}`;

  try { await record(db, caller.athleteId, role, row.id, !change.give, change.give); } catch (err) {
    console.error('[super-roles] not recorded, nothing changed:', errorCode(err));
    return no(503, 'not_recorded', 'השינוי לא נרשם, ולכן לא נעשה. אפשר לנסות שוב.', 'The change could not be recorded, so it was not made. Try again.');
  }
  /** The line says it changed and it did not: a second line says it is as before. */
  const undone = () => record(db, caller.athleteId, role, row.id, change.give, !change.give).catch((err) => console.error('[super-roles] the line for a change that was not made stays:', row.id, errorCode(err)));

  // Only while the row still holds what was read: another save can land between.
  let save = db.from('athletes').update({ role: next.role, extra_roles: next.extra_roles, ...(core ? { is_core_runner: true } : {}) }).eq('id', row.id);
  save = row.role === null ? save.is('role', null) : save.eq('role', row.role);
  save = row.extra_roles === null ? save.is('extra_roles', null) : save.eq('extra_roles', held);
  // Given only to somebody who is active at that moment too. Taking is from anybody.
  if (change.give) save = save.eq('status', 'active');
  const saved = await save.select('id').then((r) => r, (err: unknown) => ({ data: null, error: err }));
  if (saved.error || !saved.data?.length) {
    // An answer that was lost may have been written: the row says.
    const now = await rowOf(db, row.id);
    const roles = grantedRoles(now?.role, now?.extra_roles);
    const done = !!saved.error && now?.role === next.role && roles.includes(role) === change.give;
    if (!done) {
      if (!now || roles.includes(role) !== change.give) await undone();
      if (!saved.error && change.give && now && now.status !== 'active') return notActive(role);
      return saved.error ? no(500, 'not_saved', 'השינוי לא נשמר. אפשר לנסות שוב.', 'The change was not saved. Try again.')
        : no(409, 'roles_changed', 'התפקידים השתנו בינתיים. שום דבר לא נשמר.', 'The roles changed in the meantime. Nothing was saved.', { roles });
    }
  }
  if (!change.give && role === 'admin') {
    const putBack = async () => {
      const write = () => db.from('athletes').update({ role: row.role, extra_roles: row.extra_roles ?? [] }).eq('id', row.id)
        .eq('role', next.role).eq('extra_roles', `{${next.extra_roles.join(',')}}`).select('id');
      let res = await write();
      if (res.error) res = await write();
      const back = !res.error && !!res.data?.length;
      if (back) await undone();
      return back;
    };
    const end = await keepLastAdmin(db, row.id, putBack);
    if (end === 'put_back') return { status: 400, body: { ...LAST_ADMIN } };
    if (end === 'not_put_back') return no(500, 'not_put_back', 'תפקיד המנהל הוסר, וייתכן שלא נשאר במועדון מנהל או מנהלת. צריך לתת את התפקיד עכשיו.', 'The admin role was taken and there may be no admin left. Give the role to somebody now.');
  }
  return { status: 200, body: { success: true, changed: true, athleteId: row.id, roles: grantedRoles(next.role, next.extra_roles) } };
}
