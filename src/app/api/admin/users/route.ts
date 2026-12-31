import { isAdminCaller, requireAdminCaller } from '@/lib/auth/require-admin';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { releaseBeforeLeaving, releaseTrainees } from '@/lib/academy/release-trainees';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { COACHING_ROLES, heldRoles, STAFF_HOLDING_ROLES } from '@/lib/auth/roles';
import { anotherAdmin, keepLastAdmin, LAST_ADMIN } from '@/lib/admin/last-admin';
import { removeOwnLogins } from '@/lib/admin/logins';
import { ADMIN_TARGET, athleteDeleteBlock, COACH_RECORD, coachDeleteBlock, deleteTargetRefusal, isReferenceError, UNKNOWN_BLOCK } from '@/lib/admin/delete-guard';
import { canGrantAdmin } from '@/lib/constants';
import { holdsAdmin } from '@/lib/admin/member-status';
import { adminRoleElsewhere } from '@/lib/admin/super-roles';
import { appendLog } from '@/lib/access/grants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isCoreRunner } from '@/lib/core-runner';
import { readMaintenance } from '@/lib/maintenance';
import { dashLast, HIDDEN_NAME, OPEN, waitingView } from '@/lib/admin/not-let-in';
import { isBlockedByMaintenance } from '@/lib/admin/entry-queue';
import { stravaToCheck } from '@/lib/strava/whose';
import { eraseHealthDeclarations, eraseResultApprovals } from '@/lib/account/self-delete';
import { eraseStoredIdsAfterDelete } from '@/lib/account/stored-ids';
import { stravaLoginEmail } from '@/lib/admin/purge-athlete';
import { eraseSignInsAfterDelete } from '@/lib/auth/sign-in-erase';
import { eraseYouthData, SHARED_ADDRESS, youthFormsToErase } from '@/lib/account/youth-data';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const ROLE_HE: Record<string, string> = { admin: 'מנהל', coach: 'מאמן', academy_coach: 'מאמן אקדמיה', academy_manager: 'מנהל אקדמיה', runner: 'חבר מועדון', core_runner: 'גרעין', viewer: 'צפייה' };

/** A trainee of theirs could not be released, and the role change was taken back, or could not be. */
const ROLE_STAYS = { error: 'לא הצלחנו לשחרר את כל המתאמנים של החשבון הזה, ולכן התפקיד לא השתנה. אפשר לנסות שוב.' };
const ROLE_GONE = { error: 'התפקיד השתנה, אבל לא כל המתאמנים של החשבון הזה שוחררו. צריך להעביר אותם למאמן אחר מאזור האקדמיה.' };

type UserRole = 'admin' | 'coach' | 'runner' | 'core_runner' | 'viewer';

/** Postgres "column does not exist" — migration 091 not pasted in yet. */
const UNDEFINED_COLUMN = '42703';

/**
 * Staff gate on a VERIFIED session. This route used to resolve its caller from
 * the `x-user-email` header, which meant sending one line — `x-user-email:
 * <any coach's address>` — was enough to hand yourself the coach role through
 * PUT, or delete any athlete and all their activities through DELETE. Nothing
 * about the request is trusted now except the JWT.
 */
async function requireStaff(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!caller.isSuperUser && !caller.isStaff) {
    return {
      denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }),
      caller,
    };
  }
  return { denied: null, caller };
}

interface User {
  id: string;
  /** Null for a caller who is not an admin (ROLE-AUDIT S6): see GET. */
  email: string | null;
  name: string;
  role: UserRole;
  groupId?: string | null;
  onboardingStatus?: string;
  approved?: boolean;
  approvedAt?: string | null;
  lastSeenAt?: string | null;
  createdAt?: string | null;
  /** In the גרעין. Read through isCoreRunner(), so the legacy role counts too. */
  isCoreRunner?: boolean;
  /**
   * Came in through the academy form. An unapproved one is in the academy's intake,
   * admitted from the academy screen, not from the approvals list.
   */
  isAcademy?: boolean;
  /**
   * Is the maintenance window keeping this person out RIGHT NOW — the same
   * verdict `resolveVerifiedCaller` enforces, resolved here rather than in the
   * browser. Approval is only one of the two doors, so a roster that shows
   * `approved: true` and nothing else is how "I approved them and they still
   * can't get in" happened repeatedly.
   *
   * The allowlist itself deliberately does NOT ship with this: the screen needs
   * the answer, not the list.
   */
  blocked?: boolean;
  /**
   * A watch is CONNECTED, from garmin_auth/strava_auth presence — never
   * `onboarding_status`, which said `garmin_authed` for people whose credential
   * had since been cleared. Presence only; the credentials are encrypted at rest
   * and never leave the server.
   */
  hasWatch?: boolean;
}

const BASE_COLUMNS =
  'id, email, name, role, group_id, onboarding_status, approved, approved_at, last_seen_at, created_at';

export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaff(request);
    if (denied) return denied;
    // ROLE-AUDIT S6: every member's address is the admin's, not every staff account's. A club
    // coach still opens the roster here (Coach Tools: User Manager, the Garmin history repair,
    // the notification picker), all of which work by id and name; editing a member (PUT,
    // DELETE) was already admin-only. So the roster stays staff-wide and the email goes only
    // to the primary admin, an extra-role admin and the super user.
    const seesEmail = isAdminCaller(caller);

    const supabase = createServerClient();

    // is_core_runner is asked for so the roster can show and edit גרעין
    // membership in the same place as the role and the דבוקה. Migrations here are
    // applied by hand, so "091 isn't pasted in yet" is a state a reader can hit —
    // fall back to the base columns rather than 500ing the whole roster. The
    // legacy role value still reads as in, so the list stays correct either way.
    // PRESENCE only (migration 165's generated columns), never the credential — see hasWatch below.
    const CREDENTIALS = 'garmin_auth:has_garmin, strava_auth:has_strava';
    const withFlag = await supabase
      .from('athletes')
      .select(`${BASE_COLUMNS}, ${CREDENTIALS}, is_core_runner, is_academy`)
      .order('email');

    const { data: athletes, error } =
      withFlag.error?.code === UNDEFINED_COLUMN
        ? await supabase.from('athletes').select(`${BASE_COLUMNS}, ${CREDENTIALS}`).order('email')
        : withFlag;

    if (error) throw error;

    // One read for the whole roster (15 s cached, fails open), not one per row.
    const maintenance = await readMaintenance();

    // Who was never let in: by the caller (behind a switch); asked only when somebody was not.
    const rows = (athletes || []) as any[];
    const view = rows.some((a) => a.approved === false) ? await waitingView(supabase, caller) : OPEN;
    const users: User[] = rows.filter((a) => view(a.id) !== 'gone').map((a: any) => ({
      id: a.id,
      email: seesEmail ? a.email : null,
      name: view(a.id) === 'dash' ? HIDDEN_NAME : a.name,
      role: (a.role || 'runner') as UserRole,
      groupId: a.group_id,
      onboardingStatus: a.onboarding_status || 'active',
      approved: a.approved ?? true,
      approvedAt: a.approved_at,
      lastSeenAt: a.last_seen_at,
      createdAt: a.created_at ?? null,
      isCoreRunner: isCoreRunner(a),
      isAcademy: a.is_academy === true,
      blocked: isBlockedByMaintenance({ id: a.id, email: a.email }, maintenance),
      hasWatch: !!(a.garmin_auth || a.strava_auth),
    }));

    return NextResponse.json({ users: dashLast(view, users, (u) => u.id), maintenance: maintenance.on });
  } catch (error) {
    console.error('Failed to fetch users:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to fetch users' },
      { status: 500 }
    );
  }
}

/** Into the permissions log, as the roles screen writes it: ids and the change. It never fails a save. */
async function logRole(supabase: ReturnType<typeof createServerClient>, caller: { athleteId: string | null }, athleteId: string, was: string | null, role: string, dropped: string[]) {
  try {
    const { data } = await supabase.from('athletes').select('id, name').in('id', [athleteId, ...(caller.athleteId ? [caller.athleteId] : [])]);
    const name = (id: string | null) => ((data ?? []) as Array<{ id: string; name: string | null }>).find((r) => r.id === id)?.name ?? null;
    await appendLog(supabase, {
      by: caller.athleteId, byName: name(caller.athleteId), athleteId, name: name(athleteId),
      what: `${ROLE_HE[was ?? 'runner'] ?? was} ← ${ROLE_HE[role]}${dropped.map((r) => ` · − ${ROLE_HE[r] ?? r}`).join('')}`,
    });
  } catch (err) { noteSwallowed('admin.users.log', err); }
}

export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireAdminCaller(request);   // Q-187: role change is admin-only
    if (denied) return denied;

    const supabase = createServerClient();
    const body = await request.json();
    const { email, role } = body;

    if (!email || !role) {
      return NextResponse.json(
        { error: 'Email and role are required' },
        { status: 400 }
      );
    }

    if (!['admin', 'coach', 'runner', 'core_runner', 'viewer'].includes(role)) {
      return NextResponse.json(
        { error: 'Invalid role' },
        { status: 400 }
      );
    }

    const { data: athlete, error: findError } = await supabase
      .from('athletes')
      .select('id, role, extra_roles')
      .eq('email', email)
      .maybeSingle();

    if (findError) throw findError;

    if (!athlete) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    // Only the designated granter may create or remove admins. This blocks both
    // promoting someone TO admin and demoting an existing admin FROM anyone else.
    // Admin beside another role is admin too: changing only `role` would leave it, and say that it is gone.
    const wasAdmin = holdsAdmin(athlete);
    const touchesAdmin = role === 'admin' || wasAdmin;
    if (touchesAdmin && !canGrantAdmin(caller.email)) {
      return NextResponse.json(
        { error: 'Only the club admin account can grant or remove the admin role.' },
        { status: 403 }
      );
    }

    // Item 167: with `super_user_roles` on, admin is given and taken in its own route. Asked only when this save would do that.
    if (wasAdmin !== (role === 'admin')) {
      const elsewhere = await adminRoleElsewhere(supabase);
      if (elsewhere) return elsewhere;
    }

    // S66 (B5): nobody takes admin away from themselves, the same rule as /api/admin/roles.
    if (athlete.id === caller.athleteId && wasAdmin && role !== 'admin') {
      return NextResponse.json({ error: 'You cannot remove your own admin role.' }, { status: 400 });
    }
    const takesAdmin = wasAdmin && role !== 'admin';
    if (takesAdmin && !(await anotherAdmin(supabase, athlete.id))) {
      return NextResponse.json(LAST_ADMIN, { status: 400 });
    }

    // Admin goes off beside the main role too, in the same write. This list shows one role a person: a staff account that is
    // made a member here gives up its other staff roles as well, or it would go on coaching while the list says "runner".
    // From one member role to another (runner to גרעין) nothing beside it is touched: an academy manager keeps that role.
    const held = Array.isArray(athlete.extra_roles) ? (athlete.extra_roles as string[]) : [];
    const toMember = !STAFF_HOLDING_ROLES.includes(role) && STAFF_HOLDING_ROLES.includes(athlete.role ?? '');
    const besides = held.filter((r) => !(toMember ? STAFF_HOLDING_ROLES.includes(r) : takesAdmin && r === 'admin'));
    const dropped = held.filter((r) => !besides.includes(r) && r !== athlete.role);
    const update = dropped.length || besides.length !== held.length ? { role, extra_roles: besides } : { role };
    // No longer able to coach in the academy: their trainees go with the role, as on the roles screen. Who they are is read
    // before the save: when it is not known, nothing changes.
    const coaches = (roles: string[]) => roles.some((r) => COACHING_ROLES.includes(r));
    const stopsCoaching = coaches(heldRoles(athlete.role, held)) && !coaches(heldRoles(role, besides));
    const trainees = stopsCoaching ? await traineeIdsOfCoach(supabase, athlete.id, { orThrow: true }) : [];
    const { error: updateError } = await supabase.from('athletes').update(update).eq('id', athlete.id);

    if (updateError) throw updateError;
    const putBack = async () => {
      // Only while the row still holds everything this save wrote, the roles beside the main one too.
      const beside = 'extra_roles' in update;
      const write = () => {
        const q = supabase.from('athletes').update(beside ? { role: athlete.role, extra_roles: held } : { role: athlete.role }).eq('id', athlete.id).eq('role', role);
        return (beside ? q.eq('extra_roles', `{${besides.join(',')}}`) : q).select('id');
      };
      let res = await write();
      if (res.error) res = await write();
      // No row: it does not hold what this save wrote any more, so nothing was put back.
      return !res.error && !!res.data?.length;
    };
    if (takesAdmin) {
      const end = await keepLastAdmin(supabase, athlete.id, putBack);
      if (end === 'put_back') return NextResponse.json(LAST_ADMIN, { status: 400 });
      if (end === 'not_put_back') throw new Error('the admin role was not put back');
    }
    if (stopsCoaching) {
      const { kept } = await releaseTrainees(supabase, { id: athlete.id }, trainees, caller.athleteId, 'coach_role_removed');
      if (kept.length) {
        const back = await putBack();
        console.error('Users: trainees not released:', kept, back ? 'role put back' : 'role NOT put back');
        const said = back ? ROLE_STAYS : ROLE_GONE;
        return NextResponse.json({ ...said, error: said.error, code: 'trainees_not_released' }, { status: 500 });
      }
    }

    if (athlete.role !== role || 'extra_roles' in update) await logRole(supabase, caller, athlete.id, athlete.role, role, dropped);

    // As in /api/admin/roles: a Strava nobody can vouch for is said, never blocked.
    const gained = ['admin', 'coach'].includes(role) && athlete.role !== role;
    const check = gained && await stravaToCheck(supabase, athlete.id) ? { stravaToCheck: true } : {};
    return NextResponse.json({ ...check, success: true, user: { email, role } });
  } catch (error) {
    console.error('Failed to update user role:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to update user role' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const { denied, caller } = await requireAdminCaller(request);   // Q-187: delete is admin-only
    if (denied) return denied;

    const supabase = createServerClient();

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'User id is required' }, { status: 400 });
    }

    // Get the athlete before deleting
    const { data: athlete } = await supabase
      .from('athletes')
      .select('email, role, extra_roles, is_super_user, strava_athlete_id')
      .eq('id', id)
      .single();

    if (!athlete) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Never delete admin users
    if (athlete.role === 'admin') {
      return NextResponse.json({ error: ADMIN_TARGET, code: 'protected' }, { status: 403 });
    }
    // …nor one who is admin by an extra role or the super-user flag, nor yourself.
    const refusal = deleteTargetRefusal(caller, id, athlete);
    if (refusal) return NextResponse.json(refusal, { status: 403 });

    // A legacy coaches row, and what would stop the delete. All before the login goes.
    const { data: coachRecord, error: coachError } = await supabase
      .from('coaches')
      .select('id')
      .eq('email', athlete.email)
      .maybeSingle();
    if (coachError) throw coachError;
    for (const block of [await athleteDeleteBlock(supabase, id), coachRecord ? await coachDeleteBlock(supabase, coachRecord.id, id) : null]) {
      if (block?.error) throw new Error(`references not read: ${block.error}`);
      if (block?.blocked) return NextResponse.json({ error: block.blocked, code: 'blocked' }, { status: 409 });
    }
    // Any coaches row refuses, also one that owns no athlete (the rule live since the 22.12 hotfix): its plans,
    // packs and academy rows are ON DELETE CASCADE too, so it is never deleted from this screen.
    if (coachRecord) return NextResponse.json({ error: COACH_RECORD, code: 'blocked' }, { status: 409 });

    // The under-21 form is found by the address only. It may be somebody else's: nothing is deleted.
    const own21 = await youthFormsToErase(supabase, id, [athlete.email]);
    if (own21.error) throw new Error(`under-21 forms not read: ${own21.error}`);
    if (own21.unsure) return NextResponse.json({ error: SHARED_ADDRESS, code: 'blocked' }, { status: 409 });

    // Whoever they coach goes before anything of theirs does; not everybody → nothing is deleted.
    const stop = await releaseBeforeLeaving(supabase, { id }, caller.athleteId);
    if (stop) return NextResponse.json(stop, { status: 500 });

    // The form (health answers, a parent's details), while the address is known: it fails → the person and the login stay.
    const youth = await eraseYouthData(supabase, id, own21.forms);
    if (youth.failed.length) throw new Error(`youth data not erased: ${youth.failed.join('; ')}`);
    // No key ties these to the person's row, so they would stay. Before the login, for the same reason.
    const approvals = await eraseResultApprovals(supabase, id) && await eraseResultApprovals(supabase, id); // asked again once
    if (approvals) throw new Error(`not erased: ${approvals}`);
    // The files of a health declaration do not go with its rows. The same place, for the same reason.
    const health = await eraseHealthDeclarations(supabase, id) && await eraseHealthDeclarations(supabase, id); // asked again once
    if (health) throw new Error(`not erased: ${health}`);

    // Their login before the row (lib/admin/logins says why): it fails → the person is still there (a youth's forms and
    // health answers are already gone), try again.
    const loginError = await removeOwnLogins(supabase, { id, email: athlete.email, strava_athlete_id: athlete.strava_athlete_id });
    if (loginError) throw new Error(`login not removed: ${loginError}`);

    // Delete all related data
    await supabase.from('athlete_activities').delete().eq('athlete_id', id);
    await supabase.from('workout_deliveries').delete().eq('athlete_id', id);

    // Delete the athlete record
    const { error } = await supabase.from('athletes').delete().eq('id', id);
    if (error) throw error;
    await eraseStoredIdsAfterDelete(supabase, id);
    await eraseSignInsAfterDelete(supabase, id, [athlete.email, stravaLoginEmail(athlete.strava_athlete_id)]);
    if (youth.erased) console.log(`[admin/users] deleted ${id}: under-21 forms erased: ${youth.erased}`);

    return NextResponse.json({ success: true, ...(youth.erased ? { youthForms: youth.erased } : {}) });
  } catch (error) {
    console.error('Failed to delete user:', errorCode(error));
    if (isReferenceError(error)) return NextResponse.json({ error: UNKNOWN_BLOCK, code: 'blocked' }, { status: 409 });
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
  }
}
