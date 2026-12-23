import { NextResponse } from 'next/server';
import { computeSetupState } from '@/lib/onboarding/setup-tasks';
import { kitSizeSetupInput } from '@/lib/kit-sizes';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { REPORT_RUN_TYPES, runDateOf } from '@/lib/reports/last-7-days';
import { optionalSetupLeft, type Person } from '@/lib/admin/people';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { PUSH_DEAD_DAYS, pushLooksDead, type DeviceReceipt } from '@/lib/push-health';
import { lifecycleOn } from '@/lib/lifecycle/server';
import { tenureOf, type Tenure } from '@/lib/lifecycle/tenure';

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
//
// member_lifecycle (flag, off by default, per caller): each person also carries
// `tenureMonths`, `tenureSince` (Israel date) and `tenureBasis` — additive, so an
// older client reads the same list. Off = the answer as before.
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
 * face's push signal).
 */
const ADMIN_ONLY_EXTRA_ROLES = new Set(['admin']);
function forStaff<P extends Person>(p: P): P {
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

/**
 * Tenure ("איתנו X חודשים") per member, lib/lifecycle/tenure.ts. `null` when the read fails: the list then goes
 * out without the fields rather than with wrong ones. Removed members are not on this list, so the end is today.
 */
async function readTenures(supabase: ReturnType<typeof createServerClient>): Promise<Map<string, Tenure | null> | null> {
  const { data, error } = await supabase
    .from('athletes')
    .select('id, created_at, approved_at, is_academy, academy_joined_on')
    .eq('coach_id', COACH_ID)
    .or(NOT_ADMIN);
  if (error) return null;
  const now = new Date();
  const out = new Map<string, Tenure | null>();
  for (const a of (data || []) as Array<{ id: string; created_at: string | null; approved_at: string | null; is_academy: boolean | null; academy_joined_on: string | null }>) {
    out.set(a.id, tenureOf({ createdAt: a.created_at, approvedAt: a.approved_at, isAcademy: a.is_academy, academyJoinedOn: a.academy_joined_on }, now));
  }
  return out;
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const isAdmin = isAdminCaller(caller);

    const supabase = createServerClient();
    // member_lifecycle (flag, off by default): tenure per member, read on its own so the list above never depends on it.
    const tenureRead = lifecycleOn(supabase, caller.athleteId).then((on) => (on ? readTenures(supabase) : null)).catch(() => null);
    const since = new Date(Date.now() - RUN_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const [athletes, groups, runs, pushes, recentSends, boots] = await Promise.all([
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
    ]);
    if (athletes.error) throw athletes.error;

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

    const push = new Map<string, { n: number; last: string | null }>();
    for (const s of (pushes.data || []) as { athlete_id: string | null; last_success_at: string | null }[]) {
      if (!s.athlete_id) continue;
      const cur = push.get(s.athlete_id) || { n: 0, last: null };
      cur.n++;
      if (s.last_success_at && (!cur.last || s.last_success_at > cur.last)) cur.last = s.last_success_at;
      push.set(s.athlete_id, cur);
    }

    // Removed members are dropped HERE, not in the query. Prod's athlete_status
    // enum is active | invited | disconnected — `.neq('status', 'removed')`
    // made Postgres reject the whole read (22P02), so the screen was a 500 for
    // everybody. A string compare can't fail that way, and still does the right
    // thing once the enum gains the value.
    const people: Person[] = ((athletes.data || []) as AthleteRow[])
      .filter(a => a.status !== REMOVED_STATUS)
      .map(a => ({
      id: a.id,
      name: a.name || '',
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
      lastRunDay: lastRun.get(a.id) ?? null,
      lastSeenAt: a.last_seen_at,
      joinedAt: a.created_at,
      // What the setup checklist still lists, computed the same way the member's own
      // card does. "Done" is the stamp OR nothing left: the stamp is only written
      // when the member taps the celebration card, so somebody who did every task
      // and never tapped it read "not finished" forever.
      ...setupSummary(a, push.get(a.id)?.n ?? 0),
      pushDevices: push.get(a.id)?.n ?? 0,
      lastPushAt: push.get(a.id)?.last ?? null,
      pushDead: pushLooksDead(devicesOf.get(a.id) || [], sentTo.get(a.id) || 0),
      openedAs: opened.get(a.id)?.as ?? null,
      openedAt: opened.get(a.id)?.at ?? null,
      // The areas the People wall filters by, and the face it draws (2026-10-20).
      isAcademy: !!a.is_academy,
      isCore: !!a.is_core_runner,
      // A Strava placeholder ("avatar/athlete/large.png") is no photo.
      avatarUrl: a.avatar_url && /^https?:\/\//.test(a.avatar_url) ? a.avatar_url : null,
      extraRoles: a.extra_roles ?? [],
    }));

    const tenures = await tenureRead;
    const withTenure = tenures
      ? people.map((p) => {
        const t = tenures.get(p.id) ?? null;
        return { ...p, tenureMonths: t?.months ?? null, tenureSince: t?.since ?? null, tenureBasis: t?.basis ?? null };
      })
      : people;

    return NextResponse.json({ today: israelToday(), people: isAdmin ? withTenure : withTenure.map(forStaff) });
  } catch (error) {
    console.error('Failed to build people list:', error);
    return NextResponse.json({ error: 'Failed to build people list' }, { status: 500 });
  }
}
