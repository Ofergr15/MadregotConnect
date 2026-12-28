import { NextResponse } from 'next/server';
import { computeSetupState } from '@/lib/onboarding/setup-tasks';
import { kitSizeSetupInput } from '@/lib/kit-sizes';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { REPORT_RUN_TYPES, runDateOf } from '@/lib/reports/last-7-days';
import { optionalSetupLeft, type Person } from '@/lib/admin/people';
import { dashLast, HIDDEN_NAME, OPEN, waitingView } from '@/lib/admin/not-let-in';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { pushReach } from '@/lib/push';
import { loadNotConnectedIds } from '@/lib/academy/no-data-server';
import { lifecycleOn } from '@/lib/lifecycle/events';
import { tenures } from '@/lib/lifecycle/extras';
import { PUSH_DEAD_DAYS, pushLooksDead, type DeviceReceipt } from '@/lib/push-health';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/admin/people — the admin's People list and member card (#71 phase 2).
//
// Account health rather than training: approved or waiting, which watch feeds
// the data, when the last run actually arrived, when they last opened the app,
// whether setup was finished, and whether a push can reach them. The member's
// training stays on their own profile, one tap away.
//
// Four reads, all in parallel. The runs read is bounded to 60 days and reduced to
// "latest run day" here; somebody quiet for longer than that reads as "no run in
// 60 days", which is the same answer for an admin.
// ═════════════════════════════════════════════════════════════════════════════

/**
 * ROLE-AUDIT S10: what a staff member who is not an admin does not get. The list stays
 * staff-wide on purpose: the coach space (runners, week), the People wall, pack moves and the
 * native management screens all read it, by name, pack, watch, last run and last seen. What
 * goes only to the primary admin, an extra-role admin and the super user is the account
 * support detail: how and when they last opened the app (`openedAs`, `openedAt`), when a push
 * last reached them (`lastPushAt`), and which admin grants they hold (an `admin` entry in
 * `extraRoles`). Kept for everyone, because a screen draws them and the native decoder needs
 * them: `role` (the wall's staff area), `setupDone`/`setupLeft`, `pushDevices`/`pushDead` (the
 * face's push signal). `isTestAccount` (A50) is for admins too: it is not even read for anybody else.
 */
const ADMIN_ONLY_EXTRA_ROLES = new Set(['admin']);
function forStaff(p: Person): Person {
  return {
    ...p,
    openedAs: null,
    openedAt: null,
    lastPushAt: null,
    extraRoles: (p.extraRoles ?? []).filter((r) => !ADMIN_ONLY_EXTRA_ROLES.has(r)),
  };
}

/** Same exclusion as /api/admin/overview: the admin account is not a member. */
const NOT_ADMIN = 'role.is.null,role.neq.admin';
const RUN_WINDOW_DAYS = 60;

interface AthleteRow {
  id: string;
  name: string | null;
  role: string | null;
  group_id: string | null;
  pending_group_id?: string | null;
  pending_group_from?: string | null;
  status: string | null;
  approved: boolean | null;
  garmin_auth: unknown;
  strava_auth: unknown;
  last_seen_at: string | null;
  created_at: string | null;
  onboarding_completed_at: string | null;
  is_academy?: boolean | null;
  is_core_runner?: boolean | null;
  avatar_url?: string | null;
  extra_roles?: string[] | null;
  data_source?: string | null;
  phone?: string | null;
  birth_date?: string | null;
  gender?: string | null;
  shirt_size?: string | null;
  shoe_size?: string | null;
  pants_size?: string | null;
  tights_size?: string | null;
  socks_size?: string | null;
}

function setupSummary(a: AthleteRow, pushCount: number) {
  const state = computeSetupState({
    hasGarminAuth: !!a.garmin_auth,
    hasStravaAuth: !!a.strava_auth,
    dataSource: a.data_source || null,
    avatarUrl: a.avatar_url && /^https?:\/\//.test(a.avatar_url) ? a.avatar_url : null,
    phone: a.phone || null,
    birthDate: a.birth_date || null,
    gender: a.gender || null,
    shirtSize: a.shirt_size || null,
    shoeSize: a.shoe_size || null,
    ...kitSizeSetupInput(a as unknown as Record<string, unknown>),
    pushSubscriptions: pushCount,
    groupName: null,
    hasActiveShoe: false,
  });
  const setupLeft = optionalSetupLeft(state.tasks);
  return { setupLeft, setupDone: !!a.onboarding_completed_at || setupLeft.length === 0 };
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const isAdmin = isAdminCaller(caller);

    const supabase = createServerClient();
    const since = new Date(Date.now() - RUN_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const asksTenure = lifecycleOn(supabase, caller.athleteId);
    const [athletes, groups, runs, pushes, recentSends, boots, testIds] = await Promise.all([
      // garmin_auth/strava_auth for PRESENCE only, exactly as /api/admin/users
      // reads them: the credentials never leave this function.
      supabase
        .from('athletes')
        .select('id, name, role, group_id, pending_group_id, pending_group_from, status, approved, garmin_auth:has_garmin, strava_auth:has_strava, last_seen_at, created_at, onboarding_completed_at, is_academy, is_core_runner, avatar_url, extra_roles, data_source, phone, birth_date, gender, shirt_size, shoe_size, pants_size, tights_size, socks_size')
        .eq('coach_id', COACH_ID)
        .or(NOT_ADMIN)
        .order('name'),
      supabase.from('groups').select('id, name').eq('coach_id', COACH_ID),
      // Every run in the window, paged. `.limit(5000)` read as "enough" but PostgREST
      // returns at most 1000 rows, and the club logs ~1,600 activities in 60 days:
      // a member whose latest run fell outside the newest thousand showed as "no
      // run in 60 days" (lib/supabase/paginate.ts, with the id tiebreak it asks for).
      fetchAllRows<{ athlete_id: string; start_time: string }>((from, to) => supabase
        .from('athlete_activities')
        .select('athlete_id, start_time')
        .in('activity_type', REPORT_RUN_TYPES)
        .gte('start_time', since)
        .order('start_time', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to))
        .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
      fetchAllRows<DeviceReceipt & { athlete_id: string | null }>((from, to) => supabase
        .from('push_subscriptions')
        .select('athlete_id, created_at, last_success_at')
        .order('id')
        .range(from, to))
        .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
      // Who was SENT something lately, for "notifications aren't arriving" (lib/push-health).
      // Paged for the reason the runs above are.
      fetchAllRows<{ audience_id: string | null }>((from, to) => supabase
        .from('scheduled_notifications')
        .select('audience_id')
        .eq('audience_type', 'athlete')
        .eq('status', 'sent')
        .gt('last_sent_at', new Date(Date.now() - PUSH_DEAD_DAYS * 86_400_000).toISOString())
        .order('id')
        .range(from, to))
        .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
      // How each member last opened the app — the home-screen install ('app') or a
      // browser tab — from the reporter's boot event (ClientEventReporter). Newest
      // first, so the first row per member is their latest.
      fetchAllRows<{ athlete_id: string | null; message: string | null; created_at: string }>((from, to) => supabase
        .from('client_events')
        .select('athlete_id, message, created_at')
        .eq('kind', 'boot')
        .gte('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to))
        .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
      // Which rows are test accounts (athletes.is_test_account), for admins alone. A read that fails is not
      // "nobody is": the field is left out, and the app shows the list as it did before.
      isAdmin
        ? testAccountIds(supabase, { orThrow: true }).catch((e) => { console.error('people: test accounts not read', errorCode(e)); return null; })
        : null,
    ]);
    if (athletes.error) throw athletes.error;
    // Who was never let in: by the caller (behind a switch); asked only when somebody was not.
    const view = ((athletes.data || []) as AthleteRow[]).some((a) => a.approved === false) ? await waitingView(supabase, caller) : OPEN;

    // Whether a push reaches each member, by the same choice a send makes: browsers and the
    // iPhone app (MG-01). `pushDevices` is a plain number to the phones, with no way to say
    // "not known", and 0 says "off" about everybody. So an unread answer fails the request:
    // the app then keeps its last list and says it did not update.
    const reach = await pushReach(((athletes.data || []) as AthleteRow[]).map((a) => a.id));
    if (!reach) throw new Error('push devices could not be read');

    // Never throws: when it was not read nobody is marked.
    const bare = await loadNotConnectedIds(supabase, ((athletes.data || []) as AthleteRow[]).filter(a => !a.garmin_auth && !a.strava_auth).map(a => a.id), israelToday());

    const groupName = new Map(((groups.data || []) as { id: string; name: string }[]).map(g => [g.id, g.name]));

    const lastRun = new Map<string, string>();
    for (const r of (runs.data || []) as { athlete_id: string; start_time: string }[]) {
      const day = runDateOf(r.start_time);
      const seen = lastRun.get(r.athlete_id);
      if (!seen || day > seen) lastRun.set(r.athlete_id, day);
    }

    const sentTo = new Map<string, number>();
    for (const r of (recentSends.data || []) as { audience_id: string | null }[]) {
      if (r.audience_id) sentTo.set(r.audience_id, (sentTo.get(r.audience_id) || 0) + 1);
    }
    const devicesOf = new Map<string, DeviceReceipt[]>();
    for (const s of (pushes.data || []) as Array<DeviceReceipt & { athlete_id: string | null }>) {
      if (s.athlete_id) devicesOf.set(s.athlete_id, [...(devicesOf.get(s.athlete_id) || []), s]);
    }

    const opened = new Map<string, { as: 'app' | 'browser'; at: string }>();
    for (const b of (boots.data || [])) {
      if (!b.athlete_id || opened.has(b.athlete_id)) continue;
      if (b.message === 'app' || b.message === 'browser') opened.set(b.athlete_id, { as: b.message, at: b.created_at });
    }

    const lastPush = new Map<string, string>();
    for (const s of (pushes.data || []) as { athlete_id: string | null; last_success_at: string | null }[]) {
      if (!s.athlete_id) continue;
      const last = lastPush.get(s.athlete_id);
      if (s.last_success_at && (!last || s.last_success_at > last)) lastPush.set(s.athlete_id, s.last_success_at);
    }

    const withUs = (await asksTenure) ? await tenures(supabase) : null;

    // Removed members are dropped HERE, not in the query. Prod's athlete_status
    // enum is active | invited | disconnected — `.neq('status', 'removed')`
    // made Postgres reject the whole read (22P02), so the screen was a 500 for
    // everybody. A string compare can't fail that way, and still does the right
    // thing once the enum gains the value.
    const people: Person[] = dashLast(view, ((athletes.data || []) as AthleteRow[])
      .filter(a => a.status !== REMOVED_STATUS && view(a.id) !== 'gone')
      .map(a => ({
      id: a.id,
      name: view(a.id) === 'dash' ? HIDDEN_NAME : a.name || '',
      role: a.role || 'runner',
      groupId: a.group_id ?? null,
      // A move waiting for Saturday — the pack sheet shows it and can take it back.
      pendingGroupId: a.pending_group_id ?? null,
      pendingFrom: a.pending_group_from ?? null,
      groupName: a.group_id ? groupName.get(a.group_id) ?? null : null,
      status: a.status || 'active',
      approved: a.approved ?? true,
      // Which credential is present. Both at once shows as Garmin.
      source: a.garmin_auth ? 'garmin' : a.strava_auth ? 'strava' : null,
      ...(bare.has(a.id) ? { notConnected: true as const } : {}),
      lastRunDay: lastRun.get(a.id) ?? null,
      lastSeenAt: a.last_seen_at,
      joinedAt: a.created_at,
      // What the setup checklist still lists, computed the same way the member's own
      // card does. "Done" is the stamp OR nothing left: the stamp is only written
      // when the member taps the celebration card, so somebody who did every task
      // and never tapped it read "not finished" forever.
      ...setupSummary(a, reach.get(a.id)?.devices ?? 0),
      pushDevices: reach.get(a.id)?.devices ?? 0,
      lastPushAt: lastPush.get(a.id) ?? null,
      // Only a browser reports what it showed. With the iPhone app too, silence there proves nothing.
      pushDead: !reach.get(a.id)?.iphone && pushLooksDead(devicesOf.get(a.id) || [], sentTo.get(a.id) || 0),
      openedAs: opened.get(a.id)?.as ?? null,
      openedAt: opened.get(a.id)?.at ?? null,
      // The areas the People wall filters by, and the face it draws (2026-10-20).
      isAcademy: !!a.is_academy,
      isCore: !!a.is_core_runner,
      // A Strava placeholder ("avatar/athlete/large.png") is no photo.
      avatarUrl: view(a.id) === 'open' && a.avatar_url && /^https?:\/\//.test(a.avatar_url) ? a.avatar_url : null,
      extraRoles: a.extra_roles ?? [],
      ...(testIds ? { isTestAccount: testIds.has(a.id) } : {}),
      ...withUs?.get(a.id),
    })), (p) => p.id);

    return NextResponse.json({ today: israelToday(), people: isAdmin ? people : people.map(forStaff) });
  } catch (error) {
    console.error('Failed to build people list:', errorCode(error));
    return NextResponse.json({ error: 'Failed to build people list' }, { status: 500 });
  }
}
