// The club's 10-role model (Q-107a, owner decision 16.12) — what each STAFF-ish role
// reaches. Pure, so the narrowing is unit-tested apart from the DB.
//
//   1 runner · 2 core runner (is_core_runner flag) · 3 pace-group leader
//   (groups.leader_athlete_id) · 4 coach · 5 academy coach · 6 academy runner
//   (is_academy) · 7 U21 (is_youth) · 8 U21 coach · 9 club manager · 10 admin
//
// Only NARROWS what the gates already allowed. `isStaff` (lib/auth-session) still decides
// who is staff at all; this answers "staff, but over which runners":
//   full      admin, coach, club_manager, academy_manager, super user
//   academy   academy_coach with no wider role — academy runners only
//   youth     u21_coach — not staff, so no staff gate opens for it (Q-107b / the youth
//             flags decide its reach); listed so nothing ever reads it as `full`
//   none      everyone else
// A pace-group leader is a runner: nothing here, beyond the assignment itself.

export type StaffScope = 'full' | 'academy' | 'youth' | 'none';

interface ScopeCaller {
  isSuperUser: boolean;
  role?: string | null;
  roles?: string[] | null;
}

const FULL_ROLES = ['admin', 'coach', 'club_manager', 'academy_manager'];

const rolesOf = (c: ScopeCaller): string[] => (c.roles?.length ? c.roles : [c.role ?? 'runner']);

export function staffScope(c: ScopeCaller): StaffScope {
  if (c.isSuperUser) return 'full';
  const roles = rolesOf(c);
  if (roles.some((r) => FULL_ROLES.includes(r))) return 'full';
  if (roles.includes('academy_coach')) return 'academy';
  if (roles.includes('u21_coach')) return 'youth';
  return 'none';
}

/** May a STAFF caller act on this runner, given the runner's flags? Self is decided elsewhere. */
export function scopeCoversRunner(scope: StaffScope, runner: { isAcademy: boolean; isYouth: boolean }): boolean {
  if (scope === 'full') return true;
  if (scope === 'academy') return runner.isAcademy;
  return false; // 'youth' opens no staff gate in Q-107a; 'none' never did
}

/** Who picks a pace group's leader: a coach, the club manager, an admin. Not an academy or U21 coach. */
export function mayAssignPaceLeader(c: ScopeCaller): boolean {
  if (c.isSuperUser) return true;
  return rolesOf(c).some((r) => ['admin', 'coach', 'club_manager'].includes(r));
}

/**
 * Does this staff caller see pain at all (workout_feedback.pain / pain_detail and anything
 * derived from it)? Every staff role that saw it before Q-107a still does; the club manager
 * never does (owner decision 16.12) — so a route that shows pain to "staff" asks this first.
 */
export function seesPain(c: ScopeCaller): boolean {
  if (c.isSuperUser) return true;
  return rolesOf(c).some((r) => ['admin', 'coach', 'academy_coach', 'academy_manager'].includes(r));
}
