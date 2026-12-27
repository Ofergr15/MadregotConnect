import type { SupabaseClient } from '@supabase/supabase-js';
import { CONTENT_KINDS, grantsToChange, levelsFor, seesAny } from '@/lib/access/grants';
import { canApprove, isSuperUser } from '@/lib/constants';
import { isClosedRow } from '@/lib/auth/closed-row';
import { clubManagersToChange } from '@/lib/club-numbers/access';
import { addressCarriesPowers } from '@/lib/auth/invite-token';
import { hasRole, heldRoles, STAFF_HOLDING_ROLES } from '@/lib/auth/roles';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * Whoever's identity is on a row (a Strava or Apple account, an address) signs in as that row. So an
 * identity goes onto somebody else's row only from a person who has every right that row gives.
 */
export interface RightsOf { athleteId?: string | null; isSuperUser?: boolean; canApprove?: boolean; role?: string | null; roles?: string[] | null }
interface PowerRow {
  email?: string | null; role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null; is_approver?: boolean | null; is_story_editor?: boolean | null;
  status?: string | null; approved?: boolean | null;
}

async function powerRow(db: SupabaseClient, athleteId: string): Promise<PowerRow | null> {
  const read = (columns: string) => db.from('athletes').select(columns).eq('id', athleteId).maybeSingle();
  let { data, error } = await read('email, status, approved, role, extra_roles, is_super_user, is_approver, is_story_editor');
  // A database without the later columns has no such rights to give. One group at a time, as in lib/auth-session.
  for (const columns of ['email, status, approved, role, extra_roles, is_super_user, is_approver', 'email, status, approved, role, is_super_user, is_approver', 'email, role']) {
    if (error && isMissingColumn(error)) ({ data, error } = await read(columns));
  }
  if (error) throw Object.assign(new Error(`rights: member unreadable (${error.code})`), { code: error.code });
  return data as PowerRow | null;
}

/**
 * The rights of a member as they are now, for a check that has no session: a link that was started earlier.
 * Null (no rights at all) when there is no such member or their row is closed. Throws when it cannot be read.
 */
export async function rightsNow(db: SupabaseClient, athleteId: string): Promise<RightsOf | null> {
  const row = await powerRow(db, athleteId);
  if (!row || isClosedRow(row)) return null;
  return {
    athleteId,
    isSuperUser: row.is_super_user === true || isSuperUser(row.email),
    canApprove: row.is_approver === true || canApprove(row.email),
    role: row.role || 'runner',
    roles: heldRoles(row.role, row.extra_roles),
  };
}

/** What the permissions screen gives beside a role: the club managers list, the sharing switch, Content levels and ordering for others. */
async function givenOnScreen(db: SupabaseClient, athleteId: string, storyEditor: boolean, caller: RightsOf | null): Promise<boolean> {
  // Fresh, and a failed read throws: the readers the screens use answer "nobody" then.
  const [managers, grants] = await Promise.all([clubManagersToChange(db as never), grantsToChange(db as never)]);
  const has = (id: string | null | undefined, editor: boolean) => ({
    manager: !!id && managers.includes(id),
    // The same door twice: the switch, and "publishes" for sharing (lib/quality-session/access).
    editor: editor || (!!id && levelsFor({}, grants[id]).share >= 3),
    podium: !!id && !!grants[id]?.podium?.forOthers,
  });
  const theirs = has(athleteId, storyEditor);
  const content = levelsFor({}, grants[athleteId]);
  if (!theirs.manager && !theirs.editor && !theirs.podium && !seesAny(content)) return false;
  if (!caller) return true;
  const callersRow = theirs.editor && caller.athleteId ? await powerRow(db, caller.athleteId) : null;
  const own = has(caller.athleteId, callersRow?.is_story_editor === true);
  if ((theirs.manager && !own.manager) || (theirs.editor && !own.editor) || (theirs.podium && !own.podium)) return true;
  const ownContent = levelsFor({ role: caller.role, roles: caller.roles ?? [] }, caller.athleteId ? grants[caller.athleteId] : undefined);
  return CONTENT_KINDS.some((k) => content[k] > ownContent[k]);
}

/**
 * Does this row give a right that `caller` does not have? `caller` null = nobody has proved who they are (a
 * join link), so any staff right is more. The owner has them all; an admin has every role and every switch, because
 * admins give them. Throws when it cannot be read: "could not check" is never "no".
 */
export async function rowGivesMore(db: SupabaseClient, athleteId: string, caller: RightsOf | null): Promise<boolean> {
  if (caller?.isSuperUser) return false;
  const row = await powerRow(db, athleteId);
  if (!row) return false;
  if (row.is_super_user === true || isSuperUser(row.email)) return true;
  if (!caller?.canApprove && (row.is_approver === true || await addressCarriesPowers(db, row.email))) return true;
  if (hasRole(caller, 'admin')) return false;
  if (heldRoles(row.role, row.extra_roles).some((r) => STAFF_HOLDING_ROLES.includes(r) && !hasRole(caller, r))) return true;
  return givenOnScreen(db, athleteId, row.is_story_editor === true, caller);
}
