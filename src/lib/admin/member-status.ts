import type { createServerClient } from '@/lib/supabase/server';
import { heldRoles } from '@/lib/auth/roles';
import { isProtectedEmail, isSuperUser, SUPER_USER_EMAIL } from '@/lib/constants';
import { BACK_IN, writeDated } from './leaving-date';
import { anotherAdmin, keepLast, LAST_ADMIN } from './last-admin';

type Db = ReturnType<typeof createServerClient>;

/** What of a row says whether it runs the club. */
export interface ClubRunnerRow { role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null; email?: string | null }

export const holdsAdmin = (row: ClubRunnerRow) => heldRoles(row.role, row.extra_roles).includes('admin');
const isOwnerRow = (row: ClubRunnerRow) => isSuperUser(row.email);
/** A row that runs the club: admin, as the role or beside it, the super-user flag, or an address that has its powers in the code. */
export const runsTheClub = (row: ClubRunnerRow) => holdsAdmin(row) || row.is_super_user === true || isOwnerRow(row) || isProtectedEmail(row.email);

export const STATUS_PROTECTED = 'שינוי מצב של חשבון ניהול נעשה רק מחשבון ההרשאות הראשי.';
export const ROLE_FIRST = 'אי אפשר להוציא מהמועדון חשבון ניהול. קודם צריך להסיר את הרשאת הניהול.';
export const STATUS_YOURSELF = 'אי אפשר להשהות מכאן את החשבון שלך.';
export const LAST_SUPER = {
  error: 'אי אפשר להשהות את חשבון ההרשאות הראשי האחרון.', messageEn: 'The last super user cannot be paused.', code: 'last_super_user',
} as const;
/** `message`: the approval screens and the app read the sentence there. */
export const PROTECTED = {
  error: STATUS_PROTECTED, message: STATUS_PROTECTED, messageEn: 'Only a super user can change the status of an account that manages the club.', code: 'protected',
} as const;

type Refusal = { error: string; code: 'protected' | 'role_first' | 'yourself' };

/**
 * May this caller write this status on this row? One rule for every status and every way in; the route's own gate comes first.
 * An ordinary member, a coach or an academy manager: nothing here forbids it. A row that runs the club: a super user only, never out of
 * the club (the role goes first, on the roles screen), never one's own, and never the owner's.
 */
export function statusRefusal(actor: { athleteId?: string | null; isSuperUser?: boolean | null }, targetId: string, target: ClubRunnerRow, status: string): Refusal | null {
  if (!runsTheClub(target)) return null;
  if (!actor.isSuperUser) return { error: STATUS_PROTECTED, code: 'protected' };
  if (status === 'active') return null; // back in, also one's own: a removal by mistake can be undone
  if (status === 'removed') return { error: ROLE_FIRST, code: 'role_first' };
  if (actor.athleteId === targetId) return { error: STATUS_YOURSELF, code: 'yourself' };
  return isOwnerRow(target) || isProtectedEmail(target.email) ? { error: STATUS_PROTECTED, code: 'protected' } : null;
}

/** Bringing a row that runs the club back gives its powers back with it: a super user only. Anybody else's row: nothing here forbids it. */
export const backInRefusal = (actor: { isSuperUser?: boolean | null }, target: ClubRunnerRow): typeof PROTECTED | null =>
  runsTheClub(target) && !actor.isSuperUser ? PROTECTED : null;

/**
 * The same, asked by the routes that let somebody in, before they write or mail anything: is this a removed row that runs the club, and is
 * the caller not a super user? `email` alone, or when no row has the id. Not removed: null. Throws when it can't be read.
 */
export async function removedBackInRefusal(
  db: Db, actor: { isSuperUser?: boolean | null }, who: { id?: string | null; email?: string | null },
): Promise<typeof PROTECTED | null> {
  if (actor.isSuperUser) return null;
  const read = async (column: 'id' | 'email', value: string) => {
    const { data, error } = await db.from('athletes').select('status, email, role, extra_roles, is_super_user').eq(column, value);
    if (error) throw error;
    return (data ?? []) as Array<ClubRunnerRow & { status?: string | null }>;
  };
  let rows = who.id ? await read('id', who.id) : [];
  if (!rows.length && who.email) rows = await read('email', who.email);
  return rows.some((r) => r.status === 'removed' && backInRefusal(actor, r)) ? PROTECTED : null;
}

/** Is there another super user, on an account that can sign in today? Throws when it can't be read. */
export async function anotherSuperUser(db: Db, athleteId: string): Promise<boolean> {
  const [flag, owner] = await Promise.all([
    db.from('athletes').select('id, status, approved').eq('is_super_user', true),
    db.from('athletes').select('id, status, approved').eq('email', SUPER_USER_EMAIL),
  ]);
  if (flag.error) throw flag.error;
  if (owner.error) throw owner.error;
  const rows = [...(flag.data ?? []), ...(owner.data ?? [])] as Array<{ id: string; status: string | null; approved: boolean | null }>;
  return rows.some((r) => r.id !== athleteId && r.status === 'active' && r.approved !== false);
}

type Last = typeof LAST_ADMIN | typeof LAST_SUPER;

/** The checks that this status asks for: whom the club must not be left without. Empty for an ordinary member. */
function lastOnes(target: ClubRunnerRow, status: string): Array<{ said: Last; left: (db: Db, id: string) => Promise<boolean> }> {
  if (status === 'active') return [];
  return [
    ...(holdsAdmin(target) ? [{ said: LAST_ADMIN, left: anotherAdmin }] : []),
    ...(target.is_super_user === true ? [{ said: LAST_SUPER, left: anotherSuperUser }] : []),
  ];
}

/** Before the write: would it leave the club with no admin, or no super user? */
export async function leavesNobody(db: Db, athleteId: string, target: ClubRunnerRow, status: string): Promise<Last | null> {
  for (const { said, left } of lastOnes(target, status)) if (!(await left(db, athleteId))) return said;
  return null;
}

/**
 * And once more right after it (two at one moment, see `keepLast`): not left with anybody, or the row was given a role that runs the club
 * between the read and the write and this caller may not do that to it. Then the status goes back, and this says why.
 */
export async function keepSomebody(
  db: Db, actor: { athleteId?: string | null; isSuperUser?: boolean | null }, athleteId: string, was: ClubRunnerRow & { status?: string | null }, status: string,
): Promise<Last | Refusal | null> {
  if (status === 'active') return null;
  const putBack = async () => {
    // Only while the row still holds what this save wrote.
    const write = () => writeDated<{ data: Array<{ id: string }> | null; error: unknown }>({ status: was.status ?? 'active', ...(status === 'removed' ? BACK_IN : {}) },
      (values) => db.from('athletes').update(values).eq('id', athleteId).eq('status', status).select('id'));
    let res = await write();
    if (res.error) res = await write();
    return !res.error && !!res.data?.length;
  };
  const { data: now, error } = await db.from('athletes').select('email, role, extra_roles, is_super_user').eq('id', athleteId).maybeSingle();
  if (error) {
    if (!runsTheClub(was)) return null; // an ordinary member when it was read: the save stands
    if (!(await putBack())) console.error('[admin] the status of an account that runs the club was not put back:', athleteId);
    throw error;
  }
  const target = (now ?? was) as ClubRunnerRow;
  const refusal = statusRefusal(actor, athleteId, target, status);
  if (refusal) {
    if (await putBack()) return refusal;
    throw new Error('the status was not put back');
  }
  for (const { said, left } of lastOnes(target, status)) {
    const end = await keepLast(() => left(db, athleteId), athleteId, putBack);
    if (end === 'put_back') return said;
    if (end === 'not_put_back') throw new Error('the status was not put back');
  }
  return null;
}
