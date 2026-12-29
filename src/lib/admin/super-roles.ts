import type { createServerClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { grantedRoles, rolesToColumns, type GrantableRole } from '@/lib/auth/roles';
import { isProtectedEmail, isSuperUser } from '@/lib/constants';
import { isCoreRunner } from '@/lib/core-runner';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveClubScope } from '@/lib/features/flags';
import { ENABLEMENT_AUDIT_TABLE, readClubEnablementRows } from '@/lib/features/server';
import { anotherAdmin, keepLastAdmin, LAST_ADMIN } from './last-admin';
import { anotherSuperUser } from './member-status';

type Db = ReturnType<typeof createServerClient>;

/**
 * The admin role given and taken by a super user alone (item 167, POST /api/admin/super/roles). The route asks who is calling;
 * here are the rules about the person, and the record.
 *
 * The record is a row in `feature_enablement_audit` (migration 191): whom (`scope_id`), held before and after, who, when. Its
 * `feature` is `role:admin`, which is no switch, so no screen of switches lists it. Ids only. Rows are added and never deleted.
 */
export const SUPER_ROLES_SWITCH = 'super_user_roles';
export const ADMIN_ROLE_RECORD = 'role:admin';

/** On for the whole club? That row is the super user's alone to set; a row for one person says nothing here. Null: not read. */
export async function superRolesOn(db: Db): Promise<boolean | null> {
  const { rows, failed } = await readClubEnablementRows([SUPER_ROLES_SWITCH], db);
  return failed ? null : resolveClubScope(SUPER_ROLES_SWITCH, rows ?? []);
}

/** For the two older routes, before they give or take admin: null = as always (switch off). On, it is done in the new route only. */
export async function adminRoleElsewhere(db: Db): Promise<NextResponse | null> {
  const on = await superRolesOn(db);
  if (on === false) return null;
  return on
    ? NextResponse.json({ error: 'נתינה והסרה של תפקיד מנהל נעשות רק מחשבון ההרשאות הראשי, עם אישור בשם.', messageEn: 'The admin role is given and taken by a super user only, with the name confirmed.', code: 'use_super_roles' }, { status: 409 })
    : NextResponse.json({ error: 'לא הצלחנו לבדוק. אפשר לנסות שוב.', messageEn: 'This could not be checked. Try again.', code: 'read_failed' }, { status: 503 });
}

export interface AdminRoleChange { athleteId: string; give: boolean; confirmName: string }
export interface Answer { status: number; body: Record<string, unknown> }
const no = (status: number, code: string, error: string, messageEn: string, more: object = {}): Answer => ({ status, body: { error, messageEn, code, ...more } });

interface Row {
  id: string; name: string | null; email: string | null; role: string | null; extra_roles: string[] | null; status: string | null;
  approved: boolean | null; is_super_user: boolean | null; is_core_runner: boolean | null; is_test_account: boolean | null;
}
const COLUMNS = 'id, name, email, role, extra_roles, status, approved, is_super_user, is_core_runner, is_test_account';
const COACHING: readonly GrantableRole[] = ['academy_coach', 'academy_manager'];
const plain = (s: string | null) => (s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');

async function rowOf(db: Db, id: string): Promise<Row | null> {
  const { data, error } = await db.from('athletes').select(COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data as unknown as Row | null;
}

/** What this person's row or the club forbids. Null: go on. Throws when it can't be read. */
async function refusal(db: Db, caller: { athleteId: string; email: string }, row: Row, change: AdminRoleChange): Promise<Answer | null> {
  if (!plain(row.name) || plain(row.name) !== plain(change.confirmName)) {
    return no(409, 'name_mismatch', 'השם שאושר הוא לא השם של החשבון הזה. שום דבר לא השתנה.', 'The confirmed name is not the name of this account. Nothing was changed.');
  }
  if (change.give) {
    return row.status === 'active' && row.approved !== false && row.is_test_account !== true ? null
      : no(409, 'not_active', 'אפשר לתת תפקיד מנהל רק לחשבון פעיל ומאושר של חבר או חברת מועדון.', 'Admin is given only to an active, approved member account.');
  }
  const sameAddress = !!row.email && row.email.trim().toLowerCase() === caller.email.trim().toLowerCase();
  if (row.id === caller.athleteId || sameAddress) return no(400, 'yourself', 'אי אפשר להסיר מעצמך את תפקיד המנהל.', 'You cannot take the admin role from yourself.');
  if (isSuperUser(row.email) || isProtectedEmail(row.email)) return no(403, 'protected', 'ההרשאות של החשבון הזה קבועות בקוד.', 'The rights of this account are set in the code.');
  if (row.is_super_user === true && !(await anotherSuperUser(db, row.id))) {
    return no(400, 'last_super_user', 'אי אפשר להסיר תפקיד מחשבון ההרשאות הראשי האחרון.', 'A role cannot be taken from the last super user.');
  }
  if (!(await anotherAdmin(db, row.id))) return { status: 400, body: { ...LAST_ADMIN } };
  // An admin may coach trainees with no coach role. Nobody is left with a coach who cannot open their week: they are moved first.
  if (!grantedRoles(row.role, row.extra_roles).some((r) => COACHING.includes(r))) {
    const trainees = (await traineeIdsOfCoach(db, row.id, { orThrow: true })).length;
    if (trainees) return no(409, 'has_trainees', 'יש מתאמנים שמשויכים לחשבון הזה. קודם מעבירים אותם למאמן או מאמנת אחרים.', 'This account coaches trainees. Move them to another coach first.', { trainees });
  }
  return null;
}

/** One line of the record. Throws when it was not written. */
async function record(db: Db, by: string, athleteId: string, previous: boolean, enabled: boolean): Promise<void> {
  const { error } = await db.from(ENABLEMENT_AUDIT_TABLE).insert({
    feature: ADMIN_ROLE_RECORD, scope_type: 'athlete', scope_id: athleteId, enabled, previous, set_by: by, set_by_name: null, set_at: new Date().toISOString(),
  });
  if (error) throw error;
}

/** Gives or takes admin. The line is written first: a role never changes without it. Throws when something could not be read. */
export async function changeAdminRole(db: Db, caller: { athleteId: string; email: string }, change: AdminRoleChange): Promise<Answer> {
  const row = await rowOf(db, change.athleteId);
  if (!row) return no(404, 'not_found', 'החשבון לא נמצא.', 'No such account.');
  const refused = await refusal(db, caller, row, change);
  if (refused) return refused;
  const before = grantedRoles(row.role, row.extra_roles);
  if (before.includes('admin') === change.give) return { status: 200, body: { success: true, changed: false, athleteId: row.id, roles: before } };

  const next = rolesToColumns(change.give ? [...before, 'admin'] : before.filter((r) => r !== 'admin'), row.role);
  // The core squad kept only as the old role value: that value is replaced here, so it goes on as the flag.
  const core = isCoreRunner(row) && row.is_core_runner !== true && next.role !== row.role;
  const held = `{${(row.extra_roles ?? []).join(',')}}`;

  try { await record(db, caller.athleteId, row.id, !change.give, change.give); } catch (err) {
    console.error('[super-roles] not recorded, nothing changed:', errorCode(err));
    return no(503, 'not_recorded', 'השינוי לא נרשם, ולכן לא נעשה. אפשר לנסות שוב.', 'The change could not be recorded, so it was not made. Try again.');
  }
  /** The line says it changed and it did not: a second line says it is as before. */
  const undone = () => record(db, caller.athleteId, row.id, change.give, !change.give).catch((err) => console.error('[super-roles] the line for a change that was not made stays:', row.id, errorCode(err)));

  // Only while the row still holds what was read: another save can land between.
  let save = db.from('athletes').update({ role: next.role, extra_roles: next.extra_roles, ...(core ? { is_core_runner: true } : {}) }).eq('id', row.id);
  save = row.role === null ? save.is('role', null) : save.eq('role', row.role);
  save = row.extra_roles === null ? save.is('extra_roles', null) : save.eq('extra_roles', held);
  const saved = await save.select('id').then((r) => r, (err: unknown) => ({ data: null, error: err }));
  if (saved.error || !saved.data?.length) {
    // An answer that was lost may have been written: the row says.
    const now = await rowOf(db, row.id);
    const roles = grantedRoles(now?.role, now?.extra_roles);
    const done = !!saved.error && now?.role === next.role && roles.includes('admin') === change.give;
    if (!done) {
      if (!now || roles.includes('admin') !== change.give) await undone();
      return saved.error ? no(500, 'not_saved', 'השינוי לא נשמר. אפשר לנסות שוב.', 'The change was not saved. Try again.')
        : no(409, 'roles_changed', 'התפקידים השתנו בינתיים. שום דבר לא נשמר.', 'The roles changed in the meantime. Nothing was saved.', { roles });
    }
  }
  if (!change.give) {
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
