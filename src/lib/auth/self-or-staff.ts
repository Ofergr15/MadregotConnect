import { NextResponse } from 'next/server';
import { authError, requireSession } from '@/lib/auth-session';
import { maintenanceBlocks, readMaintenance } from '@/lib/maintenance';
import { createServerClient } from '@/lib/supabase/server';
import { scopeCoversRunner, staffScope } from '@/lib/auth/role-scope';

// Coach/admin-flavoured roles that may act on behalf of any athlete. Kept as
// the single source of truth — several routes each hand-rolled their own
// copy of this exact list before, and drifted (e.g. one included
// 'academy_coach', another didn't).
export const STAFF_ROLES = ['admin', 'coach', 'academy_coach'];

export function isStaffRole(role: string | null | undefined): boolean {
  return !!role && STAFF_ROLES.includes(role);
}

export interface CallerAthlete {
  athleteId: string | null;
  role: string | null;
}

/**
 * The actual "may this caller act on targetAthleteId" decision — pure, so
 * it's cheap to unit-test independently of the DB lookup that feeds it.
 */
export function isSelfOrStaff(
  caller: CallerAthlete | null,
  targetAthleteId: string,
  callerIsSuperUser: boolean,
): boolean {
  if (callerIsSuperUser) return true;
  if (!caller) return false;
  if (caller.athleteId === targetAthleteId) return true;
  return isStaffRole(caller.role);
}

/** A caller whose identity came from a verified Supabase session. */
export interface VerifiedCaller {
  email: string;
  /** Resolved by `requireSession` from the athlete row's flag OR the email literal. */
  isSuperUser: boolean;
  /** Same two sources. May approve registrations and broadcast to the club. */
  canApprove: boolean;
  /** True for admin/coach/academy_coach, incl. legacy `coaches`-only accounts. */
  isStaff: boolean;
  /** Null for a staff account with no `athletes` row. */
  athleteId: string | null;
  /**
   * The caller's own role, straight off the session. `isStaff` answers the
   * common question, but roles outside STAFF_ROLES carry entitlements too —
   * `core_runner` unlocks the premium perk tier — and those routes were reading
   * the role back out of the DB by an id the caller supplied. It's free here:
   * `requireSession` already selected it.
   */
  role: string;
  /**
   * Every role held — `role` plus migration 127's extra roles. Optional so the
   * many hand-built callers in tests stay valid; ask `hasRole(caller, …)`.
   */
  roles?: string[];
  /**
   * In the club's core squad (הגרעין) — the premium perk tier. A FLAG, not a
   * role: a coach can be in the גרעין, which `role` alone cannot express. See
   * src/lib/core-runner.ts and migration 091. It already accounts for the legacy
   * `role = 'core_runner'`, so callers should ask this and not compare the role.
   */
  isCoreRunner: boolean;
  /**
   * The caller's own group (`athletes.group_id`), straight off the session like
   * `role` — so a route that needs "my pack" does not read the athlete row again.
   * Optional so hand-built callers in tests stay valid; null/absent = no group.
   */
  groupId?: string | null;
  /**
   * Set while an admin views the app as this caller (lib/auth/view-as.ts). A GET
   * that writes as a side effect — a read mark, a cache fill, a token refresh —
   * checks it and skips the write.
   */
  viewingAsBy?: string;
}

/**
 * May this caller read or write `targetAthleteId`'s data?
 *
 * The verified-session counterpart of `isSelfOrStaff`. It takes `isStaff` as a
 * flag rather than a role string, because a legacy `coaches`-only account is
 * staff without having an `athletes` row to carry a role.
 */
export function mayActFor(
  caller: Pick<VerifiedCaller, 'isSuperUser' | 'isStaff' | 'athleteId'>,
  targetAthleteId: string,
): boolean {
  if (caller.isSuperUser || caller.isStaff) return true;
  return !!caller.athleteId && caller.athleteId === targetAthleteId;
}

/**
 * The verified replacement for `resolveCallerFromEmailHeader`: identity comes
 * from the Supabase JWT, so it cannot be forged by sending a different header.
 *
 * Returns `{ denied: Response }` to bail out with, or `{ denied: null, caller }`.
 * Pair it with `mayActFor` for the self-or-staff decision.
 */
export async function resolveVerifiedCaller(
  request: Request,
): Promise<{ denied: Response | null; caller: VerifiedCaller }> {
  // Asked alongside the session rather than after it: it depends on nobody, it
  // never rejects (it fails open), and on a cache miss it was a whole
  // function↔DB round trip in front of most routes (lab 2026-10-17). Only for a
  // request that carries a credential: an anonymous one must still cost no query.
  const early = request.headers.get('authorization') ? readMaintenance() : null;
  const auth = await requireSession(request);
  if (!auth.ok) {
    return {
      denied: authError(auth),
      caller: { email: '', isSuperUser: false, canApprove: false, isStaff: false, athleteId: null, role: '', isCoreRunner: false },
    };
  }
  // ── Maintenance mode, with teeth ─────────────────────────────────────────
  //
  // Every member, staff and self-or-staff route funnels through here, so this is
  // the one place that can make the window real. It used to be an overlay only,
  // and every way around the overlay was a one-liner in the console (see
  // src/lib/maintenance.ts) while the APIs kept serving — so "the club is closed"
  // was a picture of a closed door. The allowlist governs everyone, staff
  // included; that is the existing decision in PUT /api/maintenance.
  //
  // 503 rather than 403: this is temporary and says "come back", and it is the
  // status the rest of the app already uses for "ask again later".
  const blockedByMaintenance = maintenanceBlocks(
    { email: auth.user.email, athleteEmail: auth.user.athleteEmail, athleteId: auth.user.athleteId },
    await (early ?? readMaintenance()),
  );
  if (blockedByMaintenance) {
    return {
      denied: NextResponse.json(
        { error: 'maintenance', code: 'maintenance', message: 'האפליקציה בעבודות תחזוקה — ננסה שוב בקרוב.' },
        { status: 503 },
      ),
      caller: { email: '', isSuperUser: false, canApprove: false, isStaff: false, athleteId: null, role: '', isCoreRunner: false },
    };
  }

  return {
    denied: null,
    caller: {
      email: auth.user.email,
      // Both come off the session now rather than being recomputed from the
      // email here — an account signed in through Strava has a synthetic address
      // that no literal can match (migration 084).
      isSuperUser: auth.user.isSuperUser,
      canApprove: auth.user.canApprove,
      isStaff: auth.user.isStaff,
      athleteId: auth.user.athleteId,
      role: auth.user.role,
      roles: auth.user.roles ?? [auth.user.role],
      isCoreRunner: auth.user.isCoreRunner,
      groupId: auth.user.groupId ?? null,
      ...(auth.user.viewingAsBy ? { viewingAsBy: auth.user.viewingAsBy } : {}),
    },
  };
}

/**
 * The weakest real gate: any verified member of this club, staff or runner.
 *
 * For club-internal content that every athlete legitimately sees — the shared
 * weekly program, leaderboards, the planned-pace overlay on a teammate's run.
 * `requireSession` already rejects a valid Supabase user with no `athletes` or
 * `coaches` row, so this is "logged in AND belongs here", not merely "logged in".
 */
export async function requireMember(request: Request): Promise<Response | null> {
  const { denied } = await resolveVerifiedCaller(request);
  return denied;
}

/**
 * Staff-or-super-user gate for a route that isn't scoped to a single athlete —
 * club-wide coach views (team volume, the coach radar) and admin triage.
 * Returns a Response to bail out with, or null when the caller may proceed.
 *
 * Several routes hand-rolled this exact three-liner; new ones should use this.
 */
export async function requireStaff(request: Request): Promise<Response | null> {
  const { denied } = await requireStaffCaller(request);
  return denied;
}

/**
 * `requireStaff` for a route that also needs to know *which* staff member is
 * asking — whose messages in a club-wide list are their own, whose read-marker
 * to stamp. Same gate, and the caller comes free: `resolveVerifiedCaller`
 * already loaded it, so reaching for a second `athletes` lookup by email (as
 * this route's per-thread endpoint does) is a wasted round trip.
 */
export async function requireStaffCaller(
  request: Request,
): Promise<{ denied: Response | null; caller: VerifiedCaller }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!caller.isSuperUser && !caller.isStaff) {
    return { denied: NextResponse.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }), caller };
  }
  return { denied: null, caller };
}

/**
 * Gate for a route that acts on one athlete when given an id, and on the whole
 * club when not — the shape both activity-sync routes have. A non-staff caller
 * must name themselves; omitting the id means "sync everybody", so that's
 * staff-only.
 */
export async function requireCallerForAthlete(
  request: Request,
  targetAthleteId: string | null | undefined,
): Promise<{ denied: Response | null; caller: VerifiedCaller }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };

  if (!targetAthleteId) {
    if (!caller.isSuperUser && !caller.isStaff) {
      return {
        denied: NextResponse.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }),
        caller,
      };
    }
    return { denied: null, caller };
  }

  if (!mayActFor(caller, targetAthleteId)) {
    return { denied: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }), caller };
  }
  // Q-107a: an academy coach with no wider role acts on academy runners only (a narrowing).
  if (caller.athleteId !== targetAthleteId && staffScope(caller) === 'academy') {
    const { data } = await createServerClient().from('athletes').select('is_academy').eq('id', targetAthleteId).maybeSingle();
    if (!scopeCoversRunner('academy', { isAcademy: !!(data as { is_academy?: boolean } | null)?.is_academy, isYouth: false })) {
      return { denied: NextResponse.json({ error: 'forbidden', code: 'out_of_scope' }, { status: 403 }), caller };
    }
  }
  return { denied: null, caller };
}

// `resolveCallerFromEmailHeader` lived here: it read the caller's identity from
// the client-supplied `x-user-email` header, which stopped the app's own UI from
// acting as the wrong person but not a raw API call that simply wrote a different
// address. It's gone because no route reads that header any more — every one of
// them resolves identity through `resolveVerifiedCaller` above. Deleted rather
// than left deprecated so it can't be reached for by the next route.

/**
 * Gate for a pack-leader route (b23, migration 215): passes for a leader of THAT pack
 * (`pack_leaders`), or for staff / a super user. `asLeader` is true when the caller got in
 * only as a leader — the route then runs its body through `forLeader` (lib/packs/leader-safe.ts):
 * a leader is a runner, and must never receive a verdict, heart rate or pain on a teammate
 * (CLAUDE.md, "Recorded exposure change, 2026-11-24").
 *
 * A missing table (213 not pasted yet) reads as "not a leader": staff still pass.
 */
export async function requirePackLeader(
  request: Request,
  packId: string,
): Promise<{ denied: Response | null; caller: VerifiedCaller; asLeader: boolean }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller, asLeader: false };
  if (caller.isSuperUser || caller.isStaff) return { denied: null, caller, asLeader: false };
  if (!caller.athleteId || !packId) {
    return { denied: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }), caller, asLeader: false };
  }
  const { data, error } = await createServerClient()
    .from('pack_leaders')
    .select('pack_id')
    .eq('pack_id', packId)
    .eq('athlete_id', caller.athleteId)
    .maybeSingle();
  if (error || !data) {
    return { denied: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }), caller, asLeader: false };
  }
  return { denied: null, caller, asLeader: true };
}
