import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { clearMark } from '@/lib/watch/monitor-only';
import { createServerClient } from '@/lib/supabase/server';
import { canGrantAdmin } from '@/lib/constants';
import { anotherAdmin, keepLastAdmin, LAST_ADMIN } from '@/lib/admin/last-admin';
import { adminRoleElsewhere } from '@/lib/admin/super-roles';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { GRANTABLE_ROLES, grantedRoles, hasRole, rolesToColumns, type GrantableRole, type RolePerson } from '@/lib/auth/roles';
import { notifyAthlete } from '@/lib/push';
import { academyJoinedCopy, roleGrantedCopy, storyEditorCopy } from '@/lib/notifications/copy';
import { releaseTrainees } from '@/lib/academy/release-trainees';
import { coachIdsForWrite, traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { storyEditorIds } from '@/lib/quality-session/access';
import { applyAcademyMembership } from '@/lib/academy/membership-server';
import { isCoreRunner } from '@/lib/core-runner';
import { clubManagersToChange, setClubManagers } from '@/lib/club-numbers/access';
import { stravaToCheck } from '@/lib/strava/whose';
import { newlyGranted, welcomeRoleOf, WELCOME_PARAM } from '@/lib/role-views';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// "תפקידים" — who holds which role, and switching them (migration 127).
//
// Admin-only, unlike the single-role dropdown in Settings → Users, which any
// staff account may use: this screen can make somebody an academy manager, and
// that is a management decision. Granting or removing ADMIN itself stays with
// the same accounts that could do it before (the club account and the super
// user) — this screen must not become a second, wider door to it.

/** Postgres "column does not exist" — migration 127 not pasted in yet. */
const UNDEFINED_COLUMN = '42703';

const BASE = 'id, name, email, avatar_url, role, status, is_academy, is_core_runner';

// "רץ אקדמיה" is not a role column. It is `athletes.is_academy`, the flag that
// "accept" on the applicants board turns on and everything academy reads (the
// academy tab, watch pace targets, the academy feed). The switch here writes
// that same flag, so the two doors can never disagree.
//
// "אינסטגרם" is a flag too: `athletes.is_story_editor` (migration 129), which opens
// the quality session (lib/quality-session/access.ts). Read and written on its
// own, so a database without 129 keeps every other switch working; the screen
// hides this one until the column is there (`storyMigrated`).

async function requireRoleAdmin(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) {
    return { denied: NextResponse.json({ error: 'Admin access required' }, { status: 403 }), caller };
  }
  return { denied: null, caller };
}

/** The notification kind, also how GET finds when each person was last told. */
const ROLE_GRANTED_KIND = 'role_granted';

/**
 * "קיבלת תפקיד חדש" to the person, opening the app in that role's view (see
 * WELCOME_PARAM in role-views.ts). Best-effort: a failed push never fails the save.
 */
async function sendRoleGranted(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  role: string,
  caller: Pick<VerifiedCaller, 'athleteId'>,
): Promise<boolean> {
  try {
    let by: string | null = null;
    if (caller.athleteId && caller.athleteId !== athleteId) {
      const me = await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle();
      by = (me.data as { name?: string | null } | null)?.name || null;
    }
    await notifyAthlete({
      athleteId,
      kind: ROLE_GRANTED_KIND,
      actorAthleteId: caller.athleteId,
      copy: locale => roleGrantedCopy(locale, { role, by }),
      url: `/dashboard?${WELCOME_PARAM}=${role}`,
      tag: 'role-granted',
    });
    return true;
  } catch (err) {
    console.error('Roles: role-granted push failed:', errorCode(err));
    return false;
  }
}

/** "נכנסת לאקדמיה", opening the academy tab. Best-effort, like the role push. */
async function sendAcademyJoined(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  caller: Pick<VerifiedCaller, 'athleteId'>,
): Promise<boolean> {
  try {
    let by: string | null = null;
    if (caller.athleteId && caller.athleteId !== athleteId) {
      const me = await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle();
      by = (me.data as { name?: string | null } | null)?.name || null;
    }
    await notifyAthlete({
      athleteId,
      kind: ACADEMY_JOINED_KIND,
      actorAthleteId: caller.athleteId,
      copy: locale => academyJoinedCopy(locale, { by }),
      url: '/dashboard/academy',
      tag: 'academy-joined',
    });
    return true;
  } catch (err) {
    console.error('Roles: academy-joined push failed:', errorCode(err));
    return false;
  }
}

/** Roles that may hold academy trainees: the coach, and the managers above them. */
const COACHING_ROLES: readonly string[] = ['academy_coach', 'academy_manager', 'admin'];

const ACADEMY_JOINED_KIND = 'academy_joined';

/** "נוספת לשיתוף אימוני הקבוצה", opening the quality session. Best-effort. */
async function sendStoryEditor(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  caller: Pick<VerifiedCaller, 'athleteId'>,
): Promise<boolean> {
  try {
    let by: string | null = null;
    if (caller.athleteId && caller.athleteId !== athleteId) {
      const me = await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle();
      by = (me.data as { name?: string | null } | null)?.name || null;
    }
    await notifyAthlete({
      athleteId,
      kind: 'story_editor',
      actorAthleteId: caller.athleteId,
      copy: locale => storyEditorCopy(locale, { by }),
      url: '/dashboard/quality-session',
      tag: 'story-editor',
    });
    return true;
  } catch (err) {
    console.error('Roles: story-editor push failed:', errorCode(err));
    return false;
  }
}

/** Newest role_granted notification per person — the sheet's "נשלחה" line. */
async function lastNotified(supabase: ReturnType<typeof createServerClient>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const { data, error } = await supabase
    .from('scheduled_notifications')
    .select('audience_id, last_sent_at')
    .eq('kind', ROLE_GRANTED_KIND)
    .eq('audience_type', 'athlete')
    .order('last_sent_at', { ascending: false })
    .limit(500);
  if (error) return out;
  for (const r of (data || []) as Array<{ audience_id: string | null; last_sent_at: string | null }>) {
    if (r.audience_id && r.last_sent_at && !out.has(r.audience_id)) out.set(r.audience_id, r.last_sent_at);
  }
  return out;
}

function mayGrantAdmin(caller: Pick<VerifiedCaller, 'isSuperUser' | 'email'>): boolean {
  return caller.isSuperUser || canGrantAdmin(caller.email);
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireRoleAdmin(request);
    if (denied) return denied;

    const supabase = createServerClient();
    let migrated = true;
    // Cast: the column list differs between the two reads, and the rows are
    // read loosely below either way.
    let res = (await supabase.from('athletes').select(`${BASE}, extra_roles`).order('name')) as {
      data: unknown[] | null;
      error: { code?: string } | null;
    };
    if (res.error?.code === UNDEFINED_COLUMN) {
      migrated = false;
      res = await supabase.from('athletes').select(BASE).order('name');
    }
    if (res.error) throw res.error;
    // The managers fresh, and an error when not read: the app sends the switch back with every save, so a member shown
    // without it would lose it.
    const [notified, editors, managers] = await Promise.all([lastNotified(supabase), storyEditorIds(supabase), clubManagersToChange(supabase)]);
    const editor = new Set(editors || []);
    const manager = new Set(managers);

    const people: RolePerson[] = ((res.data || []) as any[])
      .filter(a => a.status !== 'removed')
      .map(a => ({
        id: a.id,
        name: a.name || '',
        email: a.email || '',
        avatarUrl: a.avatar_url || null,
        roles: grantedRoles(a.role, a.extra_roles),
        academy: a.is_academy === true,
        storyEditor: editor.has(a.id),
        coreRunner: isCoreRunner(a),
        clubManager: manager.has(a.id),
        lastNotifiedAt: notified.get(a.id) ?? null,
      }));

    return NextResponse.json({ people, migrated, storyMigrated: editors !== null, canGrantAdmin: mayGrantAdmin(caller) });
  } catch (error) {
    console.error('Failed to list roles:', errorCode(error));
    return NextResponse.json({ error: 'Failed to list roles' }, { status: 500 });
  }
}

/** Somebody else changed the roles since the admin saw them (`seenRoles`): nothing was saved, and these are the current ones. */
const rolesChanged = (roles: GrantableRole[]) => NextResponse.json({ error: 'roles_changed', code: 'roles_changed', roles }, { status: 409 });

/**
 * PUT { athleteId, roles, seenRoles?, … }: `roles` is the whole set they will hold, so it also takes away what is not in it.
 * `seenRoles`: the roles the admin saw when they chose. When the saved ones are not those, nothing is changed and nobody
 * is told (`rolesChanged`). Without it, as always: the last save wins.
 */
export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireRoleAdmin(request);
    if (denied) return denied;

    const body = (await request.json().catch(() => ({}))) as { athleteId?: unknown; roles?: unknown; seenRoles?: unknown; academy?: unknown; storyEditor?: unknown; coreRunner?: unknown; clubManager?: unknown };
    const athleteId = typeof body.athleteId === 'string' ? body.athleteId : '';
    if (!athleteId || !Array.isArray(body.roles) || (body.academy !== undefined && typeof body.academy !== 'boolean')
      || (body.storyEditor !== undefined && typeof body.storyEditor !== 'boolean')
      || (body.coreRunner !== undefined && typeof body.coreRunner !== 'boolean') || (body.clubManager !== undefined && typeof body.clubManager !== 'boolean')) {
      return NextResponse.json({ error: 'athleteId and roles are required' }, { status: 400 });
    }
    if (body.roles.some(r => !(GRANTABLE_ROLES as readonly unknown[]).includes(r))) {
      return NextResponse.json({ error: 'Unknown role' }, { status: 400 });
    }
    const wanted = body.roles as GrantableRole[];
    // Not readable is refused, never taken as "not sent": the save would go on unguarded.
    if (body.seenRoles !== undefined && (!Array.isArray(body.seenRoles) || body.seenRoles.some(r => !(GRANTABLE_ROLES as readonly unknown[]).includes(r)))) {
      return NextResponse.json({ error: 'seenRoles must be a list of roles' }, { status: 400 });
    }
    const seen = body.seenRoles as GrantableRole[] | undefined;

    const supabase = createServerClient();
    let migrated = true;
    let found = await supabase.from('athletes').select('id, name, role, extra_roles, is_academy, is_core_runner').eq('id', athleteId).maybeSingle();
    if (found.error?.code === UNDEFINED_COLUMN) {
      migrated = false;
      found = await supabase.from('athletes').select('id, name, role, is_academy, is_core_runner').eq('id', athleteId).maybeSingle() as typeof found;
    }
    if (found.error) throw found.error;
    const athlete = found.data as { id: string; name?: string | null; role: string | null; extra_roles?: string[] | null; is_academy?: boolean | null; is_core_runner?: boolean | null } | null;
    if (!athlete) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    const wasAcademy = athlete.is_academy === true;
    const academy = typeof body.academy === 'boolean' ? body.academy : wasAcademy;

    const before = grantedRoles(athlete.role, athlete.extra_roles);
    if (seen && (before.some((r) => !seen.includes(r)) || seen.some((r) => !before.includes(r)))) return rolesChanged(before);
    if (before.includes('admin') !== wanted.includes('admin') && !mayGrantAdmin(caller)) {
      return NextResponse.json(
        { error: 'Only the club admin account can grant or remove the admin role.' },
        { status: 403 },
      );
    }
    // Item 167: with `super_user_roles` on, admin is given and taken in its own route. Asked only when this save would do that.
    if (before.includes('admin') !== wanted.includes('admin')) {
      const elsewhere = await adminRoleElsewhere(supabase);
      if (elsewhere) return elsewhere;
    }
    // Nobody takes admin away from themselves here: it is the one change on this
    // screen that locks the person making it out of the screen.
    if (athlete.id === caller.athleteId && before.includes('admin') && !wanted.includes('admin')) {
      return NextResponse.json({ error: 'You cannot remove your own admin role.' }, { status: 400 });
    }
    const takesAdmin = before.includes('admin') && !wanted.includes('admin');
    if (takesAdmin && !(await anotherAdmin(supabase, athlete.id))) {
      return NextResponse.json(LAST_ADMIN, { status: 400 });
    }

    const next = rolesToColumns(wanted, athlete.role);
    if (!migrated && next.extra_roles.length) {
      // One role still fits the old column; two need 127. Say so rather than
      // silently saving half of what was asked for.
      return NextResponse.json({ error: 'migration_127_required' }, { status: 409 });
    }

    // The "אינסטגרם" switch, read on its own (no 129 yet: the read fails, and only
    // a save that asks to change it is refused).
    const story = await supabase.from('athletes').select('is_story_editor').eq('id', athlete.id).maybeSingle();
    const wasEditor = !story.error && (story.data as { is_story_editor?: boolean } | null)?.is_story_editor === true;
    const storyEditor = typeof body.storyEditor === 'boolean' ? body.storyEditor : wasEditor;
    if (storyEditor !== wasEditor && story.error) {
      return NextResponse.json({ error: 'migration_129_required' }, { status: 409 });
    }

    const update: Record<string, unknown> = migrated ? { role: next.role, extra_roles: next.extra_roles } : { role: next.role };
    if (academy !== wasAcademy) update.is_academy = academy;
    if (storyEditor !== wasEditor) update.is_story_editor = storyEditor;
    // הגרעין: the flag (the legacy role value, if any, was already replaced by `rolesToColumns`).
    if (typeof body.coreRunner === 'boolean') update.is_core_runner = body.coreRunner;
    // No longer able to coach (the coach role gone, and no manager role to coach under).
    const roles = grantedRoles(next.role, next.extra_roles);
    const stopsCoaching = before.some((r) => COACHING_ROLES.includes(r)) && !roles.some((r) => COACHING_ROLES.includes(r));
    // Before the save: when who they coach is not known, nothing changes.
    const held = stopsCoaching ? await traineeIdsOfCoach(supabase, athlete.id, { orThrow: true }) : [];
    // The same for who the club managers are.
    const managerIds = typeof body.clubManager === 'boolean' ? await clubManagersToChange(supabase) : [];
    let save = supabase.from('athletes').update(update).eq('id', athlete.id);
    if (seen) {
      // Only while the row still holds what was compared: another save can land between that read and this write.
      save = athlete.role === null ? save.is('role', null) : save.eq('role', athlete.role);
      if (migrated) save = Array.isArray(athlete.extra_roles) ? save.eq('extra_roles', `{${athlete.extra_roles.join(',')}}`) : save.is('extra_roles', null);
      const { data: saved, error } = await save.select('id');
      if (error) throw error;
      if (!saved?.length) {
        const now = await supabase.from('athletes').select(migrated ? 'role, extra_roles' : 'role').eq('id', athlete.id).maybeSingle();
        if (now.error) throw now.error;
        const row = now.data as { role: string | null; extra_roles?: string[] | null } | null;
        if (!row) return NextResponse.json({ error: 'User not found' }, { status: 404 });
        return rolesChanged(grantedRoles(row.role, row.extra_roles));
      }
    } else {
      const { error } = await save;
      if (error) throw error;
    }
    // Not "saved" when a step after it failed: what this save changed goes back, so the same save again does all of it. Only
    // that, and only while the row holds the roles this save wrote: another admin may have saved since, and theirs stays.
    // (The switches need no condition: each has two values, so another save of one can only have put it back already.)
    // Returns whether it is back, and whether they can coach now (null: not known).
    const putBack = async (stays: string[] = []): Promise<{ back: boolean; coaches: boolean | null }> => {
      const was: Record<string, unknown> = {
        role: athlete.role, extra_roles: athlete.extra_roles ?? [], is_academy: wasAcademy, is_story_editor: wasEditor, is_core_runner: athlete.is_core_runner ?? false,
      };
      const text = (v: unknown) => JSON.stringify(v ?? null);
      const undo = Object.fromEntries(Object.keys(update).filter((k) => !stays.includes(k) && text(update[k]) !== text(was[k])).map((k) => [k, was[k]]));
      if (!Object.keys(undo).length) return { back: true, coaches: null };
      const write = () => {
        const q = supabase.from('athletes').update(undo).eq('id', athlete.id).eq('role', next.role);
        return (migrated ? q.eq('extra_roles', `{${next.extra_roles.join(',')}}`) : q).select('id');
      };
      let res = await write();
      if (res.error) res = await write();
      if (!res.error && res.data?.length) return { back: true, coaches: null };
      // Not written, or no such row any more. A first try whose answer was lost may have written it.
      const { data, error } = await supabase.from('athletes').select([...new Set(['role', ...(migrated ? ['extra_roles'] : []), ...Object.keys(undo)])].join(', ')).eq('id', athlete.id).maybeSingle();
      const now = data as unknown as Record<string, unknown> | null;
      if (error || !now) return { back: false, coaches: null };
      return {
        back: Object.keys(undo).every((k) => text(now[k]) === text(undo[k])),
        coaches: grantedRoles(now.role as string | null, now.extra_roles as string[] | null).some((r) => COACHING_ROLES.includes(r)),
      };
    };
    const namesOf = async (ids: string[]) => {
      if (!ids.length) return [];
      const { data } = await supabase.from('athletes').select('id, name').in('id', ids);
      return ((data || []) as Array<{ name: string | null }>).map((r) => r.name || '').filter(Boolean);
    };
    // Before anybody is released or told.
    if (takesAdmin) {
      let coaches: boolean | null = null;
      const end = await keepLastAdmin(supabase, athlete.id, async () => { const put = await putBack(); coaches = put.coaches; return put.back; });
      if (end === 'put_back') return NextResponse.json(LAST_ADMIN, { status: 400 });
      if (end === 'not_put_back') {
        // `roleRemoved`, as below: they do not coach any more and their trainees were not released.
        const roleRemoved = stopsCoaching && held.length > 0 && !coaches;
        return NextResponse.json({ error: 'Failed to update roles', notPutBack: true, ...(roleRemoved ? { roleRemoved: true, notReleased: await namesOf(held) } : {}) }, { status: 500 });
      }
    }
    // Out of the academy, before anybody is released or told. Also when they are out already and still on a coach's list: a
    // removal that stopped halfway, or whose row could not be put back. Coaches that were not read count as left.
    const leaving = body.academy === false && (wasAcademy || (await coachIdsForWrite(supabase, athlete.id))?.length !== 0);
    if (leaving && await applyAcademyMembership(supabase, athlete.id, false, { stopOnFailure: true })) {
      const put = await putBack();
      console.error('Roles: not removed from the academy:', athlete.id, put.back ? 'row put back' : 'row NOT put back');
      // `roleRemoved`, as below: their trainees were not released either, and the same save again would not do it.
      const roleRemoved = !put.back && stopsCoaching && held.length > 0 && !put.coaches;
      return NextResponse.json({
        error: 'academy_not_removed', ...(put.back ? {} : { notPutBack: true }), ...(roleRemoved ? { roleRemoved: true, notReleased: await namesOf(held) } : {}),
      }, { status: 500 });
    }
    if (leaving) await clearMark(supabase, athlete.id);
    const trainees = stopsCoaching
      ? await releaseTrainees(supabase, { id: athlete.id, name: athlete.name ?? null }, held, caller.athleteId, 'coach_role_removed')
      : { released: 0, orphaned: 0, kept: [] };
    if (trainees.kept.length) {
      // A removal from the academy that was done stays done: the flag alone would make them a trainee with no coach.
      const put = await putBack(leaving ? ['is_academy'] : []);
      console.error('Roles: trainees not released:', trainees.kept, put.back ? 'role put back' : 'role NOT put back');
      // `roleRemoved`: it is not back, so the same save again would release nobody. They are moved by hand. Not when another
      // admin's save left them a role to coach with: then the trainees are still theirs.
      return NextResponse.json({
        error: 'trainees_not_released', notReleased: await namesOf(trainees.kept),
        ...(put.back ? {} : { notPutBack: true }), ...(!put.back && !put.coaches ? { roleRemoved: true } : {}),
      }, { status: 500 });
    }
    if (academy && !wasAcademy) await applyAcademyMembership(supabase, athlete.id, true);
    let managerBefore = false;
    if (typeof body.clubManager === 'boolean') {
      const has = managerIds.includes(athlete.id);
      managerBefore = has;
      if (body.clubManager !== has) await setClubManagers(supabase, body.clubManager ? [...managerIds, athlete.id] : managerIds.filter((x) => x !== athlete.id));
    }

    // Into הרשאות' log (lib/access/grants), in words: what changed, by whom.
    try {
      const ROLE_HE: Record<string, string> = { admin: 'מנהל', coach: 'מאמן', academy_coach: 'מאמן אקדמיה', academy_manager: 'מנהל אקדמיה' };
      const changes: string[] = [];
      for (const r of roles) if (!before.includes(r)) changes.push(`+ ${ROLE_HE[r] ?? r}`);
      for (const r of before) if (!roles.includes(r)) changes.push(`− ${ROLE_HE[r] ?? r}`);
      if (academy !== wasAcademy) changes.push(`${academy ? '+' : '−'} מתאמן אקדמיה`);
      if (storyEditor !== wasEditor) changes.push(`${storyEditor ? '+' : '−'} שיתוף האימון`);
      if (typeof body.coreRunner === 'boolean' && body.coreRunner !== isCoreRunner(athlete as never)) changes.push(`${body.coreRunner ? '+' : '−'} גרעין`);
      if (typeof body.clubManager === 'boolean' && body.clubManager !== managerBefore) changes.push(`${body.clubManager ? '+' : '−'} עמוד מספרים`);
      if (changes.length) {
        const { appendLog } = await import('@/lib/access/grants');
        const { data: me } = caller.athleteId ? await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle() : { data: null };
        await appendLog(supabase, { by: caller.athleteId ?? null, byName: (me as { name?: string } | null)?.name ?? caller.email ?? null, athleteId: athlete.id, name: athlete.name ?? null, what: changes.join(' · ') });
      }
    } catch (err) { noteSwallowed('admin.roles.log', err); /* the log never fails a save */ }
    // Only a role switched ON is news to them. Taking one away sends nothing.
    const added = newlyGranted(before, roles)[0] ?? null;
    const notified = added ? await sendRoleGranted(supabase, athlete.id, added, caller) : false;
    const academyNotified = academy && !wasAcademy ? await sendAcademyJoined(supabase, athlete.id, caller) : false;
    const storyNotified = storyEditor && !wasEditor ? await sendStoryEditor(supabase, athlete.id, caller) : false;
    // A new right on a row that has a Strava nobody can vouch for: said, never blocked (lib/strava/whose).
    const gained = !!added || (storyEditor && !wasEditor) || (body.clubManager === true && !managerBefore);
    const check = gained && await stravaToCheck(supabase, athlete.id) ? { stravaToCheck: true } : {};
    return NextResponse.json({ ...check, success: true, roles, academy, storyEditor, coreRunner: typeof body.coreRunner === 'boolean' ? body.coreRunner : undefined, clubManager: typeof body.clubManager === 'boolean' ? body.clubManager : undefined, notified: notified ? added : null, academyNotified, storyNotified, traineesReleased: trainees.released, traineesOrphaned: trainees.orphaned });
  } catch (error) {
    console.error('Failed to update roles:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update roles' }, { status: 500 });
  }
}

/**
 * POST { athleteId, action: 'notify' } — send the role push again, for somebody
 * who already holds a role: the ones granted before the push existed, or a
 * phone that missed it.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireRoleAdmin(request);
    if (denied) return denied;

    const body = (await request.json().catch(() => ({}))) as { athleteId?: unknown; action?: unknown };
    const athleteId = typeof body.athleteId === 'string' ? body.athleteId : '';
    if (!athleteId || body.action !== 'notify') {
      return NextResponse.json({ error: 'athleteId and action=notify are required' }, { status: 400 });
    }

    const supabase = createServerClient();
    let found = await supabase.from('athletes').select('id, role, extra_roles').eq('id', athleteId).maybeSingle();
    if (found.error?.code === UNDEFINED_COLUMN) {
      found = await supabase.from('athletes').select('id, role').eq('id', athleteId).maybeSingle() as typeof found;
    }
    if (found.error) throw found.error;
    const athlete = found.data as { id: string; role: string | null; extra_roles?: string[] | null } | null;
    if (!athlete) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    const role = welcomeRoleOf(grantedRoles(athlete.role, athlete.extra_roles));
    if (!role) return NextResponse.json({ error: 'no_role' }, { status: 400 });

    const sent = await sendRoleGranted(supabase, athlete.id, role, caller);
    if (!sent) return NextResponse.json({ error: 'push_failed' }, { status: 502 });
    return NextResponse.json({ success: true, role, sentAt: new Date().toISOString() });
  } catch (error) {
    console.error('Failed to resend the role notification:', errorCode(error));
    return NextResponse.json({ error: 'Failed to send' }, { status: 500 });
  }
}
