import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { canGrantAdmin } from '@/lib/constants';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { GRANTABLE_ROLES, grantedRoles, hasRole, rolesToColumns, type GrantableRole, type RolePerson } from '@/lib/auth/roles';
import { notifyAthlete } from '@/lib/push';
import { academyCoachRoleRemovedCopy, academyJoinedCopy, roleGrantedCopy, storyEditorCopy } from '@/lib/notifications/copy';
import { setPairCoaches } from '@/lib/academy/pairing-server';
import { coachIdsOf, traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { academyManagerIds } from '@/lib/notifications/staff';
import { storyEditorIds } from '@/lib/quality-session/access';
import { applyAcademyMembership } from '@/lib/academy/membership-server';
import { isCoreRunner } from '@/lib/core-runner';
import { clubManagers, setClubManagers } from '@/lib/club-numbers/access';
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
    return { denied: NextResponse.json({ error: 'Admin access required', code: 'forbidden' }, { status: 403 }), caller };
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
    console.error('Roles: role-granted push failed:', err);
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
    console.error('Roles: academy-joined push failed:', err);
    return false;
  }
}

/** Roles that may hold academy trainees: the coach, and the managers above them. */
const COACHING_ROLES: readonly string[] = ['academy_coach', 'academy_manager', 'admin'];

/**
 * Somebody stopped being an academy coach: every trainee paired with them loses them, so no
 * trainee is left "coached" by an account that can no longer open their plan. A trainee with
 * another coach keeps that one; one with nobody left lands in the manager's unassigned list.
 * The managers are told once, with how many now need a coach. Best-effort per trainee.
 */
async function releaseTrainees(
  supabase: ReturnType<typeof createServerClient>,
  coach: { id: string; name: string | null },
  caller: Pick<VerifiedCaller, 'athleteId'>,
): Promise<{ released: number; orphaned: number }> {
  const trainees = await traineeIdsOfCoach(supabase, coach.id).catch(() => [] as string[]);
  let released = 0;
  let orphaned = 0;
  for (const id of trainees) {
    const left = (await coachIdsOf(supabase, id).catch(() => [] as string[])).filter((c) => c !== coach.id);
    const r = await setPairCoaches(id, left, 'coach_role_removed').catch(() => null);
    if (!r?.ok) continue;
    released += 1;
    if (!left.length) orphaned += 1;
  }
  if (released) {
    try {
      const managers = (await academyManagerIds()).filter((m) => m !== coach.id);
      const name = coach.name || 'מאמן';
      await Promise.all(managers.map((m) => notifyAthlete({
        athleteId: m,
        kind: 'academy_coach_role_removed',
        actorAthleteId: caller.athleteId,
        copy: (locale) => academyCoachRoleRemovedCopy(locale, { coach: name, count: released, orphaned }),
        url: '/dashboard/academy',
        tag: `academy-coach-removed-${coach.id}`,
      }).catch(() => null)));
    } catch (err) {
      console.error('Roles: coach-removed push failed:', err);
    }
  }
  return { released, orphaned };
}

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
    console.error('Roles: story-editor push failed:', err);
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
    const [notified, editors, managers] = await Promise.all([lastNotified(supabase), storyEditorIds(supabase), clubManagers(supabase).catch(() => [] as string[])]);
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
    console.error('Failed to list roles:', error);
    return NextResponse.json({ error: 'Failed to list roles', code: 'internal' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireRoleAdmin(request);
    if (denied) return denied;

    const body = (await request.json().catch(() => ({}))) as { athleteId?: unknown; roles?: unknown; academy?: unknown; storyEditor?: unknown; coreRunner?: unknown; clubManager?: unknown };
    const athleteId = typeof body.athleteId === 'string' ? body.athleteId : '';
    if (!athleteId || !Array.isArray(body.roles) || (body.academy !== undefined && typeof body.academy !== 'boolean')
      || (body.storyEditor !== undefined && typeof body.storyEditor !== 'boolean')
      || (body.coreRunner !== undefined && typeof body.coreRunner !== 'boolean') || (body.clubManager !== undefined && typeof body.clubManager !== 'boolean')) {
      return NextResponse.json({ error: 'athleteId and roles are required', code: 'bad_request' }, { status: 400 });
    }
    if (body.roles.some(r => !(GRANTABLE_ROLES as readonly unknown[]).includes(r))) {
      return NextResponse.json({ error: 'Unknown role', code: 'bad_request' }, { status: 400 });
    }
    const wanted = body.roles as GrantableRole[];

    const supabase = createServerClient();
    let migrated = true;
    let found = await supabase.from('athletes').select('id, name, role, extra_roles, is_academy, is_core_runner').eq('id', athleteId).maybeSingle();
    if (found.error?.code === UNDEFINED_COLUMN) {
      migrated = false;
      found = await supabase.from('athletes').select('id, name, role, is_academy, is_core_runner').eq('id', athleteId).maybeSingle() as typeof found;
    }
    if (found.error) throw found.error;
    const athlete = found.data as { id: string; name?: string | null; role: string | null; extra_roles?: string[] | null; is_academy?: boolean | null } | null;
    if (!athlete) return NextResponse.json({ error: 'User not found', code: 'not_found' }, { status: 404 });
    const wasAcademy = athlete.is_academy === true;
    const academy = typeof body.academy === 'boolean' ? body.academy : wasAcademy;

    const before = grantedRoles(athlete.role, athlete.extra_roles);
    if (before.includes('admin') !== wanted.includes('admin') && !mayGrantAdmin(caller)) {
      return NextResponse.json(
        { error: 'Only the club admin account can grant or remove the admin role.' },
        { status: 403 },
      );
    }
    // Nobody takes admin away from themselves here: it is the one change on this
    // screen that locks the person making it out of the screen.
    if (athlete.id === caller.athleteId && before.includes('admin') && !wanted.includes('admin')) {
      return NextResponse.json({ error: 'You cannot remove your own admin role.', code: 'bad_request' }, { status: 400 });
    }

    const next = rolesToColumns(wanted, athlete.role);
    if (!migrated && next.extra_roles.length) {
      // One role still fits the old column; two need 127. Say so rather than
      // silently saving half of what was asked for.
      return NextResponse.json({ error: 'migration_127_required', code: 'migration_pending' }, { status: 409 });
    }

    // The "אינסטגרם" switch, read on its own (no 129 yet: the read fails, and only
    // a save that asks to change it is refused).
    const story = await supabase.from('athletes').select('is_story_editor').eq('id', athlete.id).maybeSingle();
    const wasEditor = !story.error && (story.data as { is_story_editor?: boolean } | null)?.is_story_editor === true;
    const storyEditor = typeof body.storyEditor === 'boolean' ? body.storyEditor : wasEditor;
    if (storyEditor !== wasEditor && story.error) {
      return NextResponse.json({ error: 'migration_129_required', code: 'migration_pending' }, { status: 409 });
    }

    const update: Record<string, unknown> = migrated ? { role: next.role, extra_roles: next.extra_roles } : { role: next.role };
    if (academy !== wasAcademy) update.is_academy = academy;
    if (storyEditor !== wasEditor) update.is_story_editor = storyEditor;
    // הגרעין: the flag (the legacy role value, if any, was already replaced by `rolesToColumns`).
    if (typeof body.coreRunner === 'boolean') update.is_core_runner = body.coreRunner;
    const { error } = await supabase.from('athletes').update(update).eq('id', athlete.id);
    if (error) throw error;
    if (academy !== wasAcademy) await applyAcademyMembership(supabase, athlete.id, academy);
    let managerBefore = false;
    if (typeof body.clubManager === 'boolean') {
      const ids = await clubManagers(supabase);
      const has = ids.includes(athlete.id);
      managerBefore = has;
      if (body.clubManager !== has) await setClubManagers(supabase, body.clubManager ? [...ids, athlete.id] : ids.filter((x) => x !== athlete.id));
    }

    const roles = grantedRoles(next.role, next.extra_roles);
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
    } catch { /* the log never fails a save */ }
    // Only a role switched ON is news to them. Taking one away sends nothing.
    const added = newlyGranted(before, roles)[0] ?? null;
    const notified = added ? await sendRoleGranted(supabase, athlete.id, added, caller) : false;
    const academyNotified = academy && !wasAcademy ? await sendAcademyJoined(supabase, athlete.id, caller) : false;
    const storyNotified = storyEditor && !wasEditor ? await sendStoryEditor(supabase, athlete.id, caller) : false;
    // No longer able to coach (the coach role gone, and no manager role to coach under).
    const couldCoach = before.some((r) => COACHING_ROLES.includes(r));
    const canCoach = roles.some((r) => COACHING_ROLES.includes(r));
    const trainees = couldCoach && !canCoach
      ? await releaseTrainees(supabase, { id: athlete.id, name: athlete.name ?? null }, caller)
      : { released: 0, orphaned: 0 };

    return NextResponse.json({ success: true, roles, academy, storyEditor, coreRunner: typeof body.coreRunner === 'boolean' ? body.coreRunner : undefined, clubManager: typeof body.clubManager === 'boolean' ? body.clubManager : undefined, notified: notified ? added : null, academyNotified, storyNotified, traineesReleased: trainees.released, traineesOrphaned: trainees.orphaned });
  } catch (error) {
    console.error('Failed to update roles:', error);
    return NextResponse.json({ error: 'Failed to update roles', code: 'internal' }, { status: 500 });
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
      return NextResponse.json({ error: 'athleteId and action=notify are required', code: 'bad_request' }, { status: 400 });
    }

    const supabase = createServerClient();
    let found = await supabase.from('athletes').select('id, role, extra_roles').eq('id', athleteId).maybeSingle();
    if (found.error?.code === UNDEFINED_COLUMN) {
      found = await supabase.from('athletes').select('id, role').eq('id', athleteId).maybeSingle() as typeof found;
    }
    if (found.error) throw found.error;
    const athlete = found.data as { id: string; role: string | null; extra_roles?: string[] | null } | null;
    if (!athlete) return NextResponse.json({ error: 'User not found', code: 'not_found' }, { status: 404 });

    const role = welcomeRoleOf(grantedRoles(athlete.role, athlete.extra_roles));
    if (!role) return NextResponse.json({ error: 'no_role', code: 'bad_request' }, { status: 400 });

    const sent = await sendRoleGranted(supabase, athlete.id, role, caller);
    if (!sent) return NextResponse.json({ error: 'push_failed', code: 'unavailable' }, { status: 502 });
    return NextResponse.json({ success: true, role, sentAt: new Date().toISOString() });
  } catch (error) {
    console.error('Failed to resend the role notification:', error);
    return NextResponse.json({ error: 'Failed to send', code: 'internal' }, { status: 500 });
  }
}
