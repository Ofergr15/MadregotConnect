/**
 * "May the person holding this session be inside the app, and if not, why not?"
 *
 * One pure function, because the answer is read in two places that must not drift:
 * /api/auth/me sends it, and the (app) layout blocks on it. It is deliberately NOT
 * derivable from `role` — a runner who was never approved, and a runner whose access
 * was revoked, both keep `role: 'runner'`, which reads as "let them in".
 *
 * Four answers, and the last two are the reason this file exists:
 *
 *   'active'   — a member. The only value that may see club content.
 *   'none'     — a verified session with no athletes row at all (resolved by the
 *                caller, not here: there is no row to pass in).
 *   'pending'  — a row that has never been approved. Somebody who just walked in
 *                and is waiting for the coach. Their screen promises an approval
 *                is coming, and re-checks itself until it lands.
 *   'inactive' — a row that WAS approved and is no longer active. Access was
 *                removed, or they never finished /join. Nothing is coming; the
 *                screen says so instead of promising an approval that will not
 *                arrive.
 *
 * Telling those two apart matters now that a Strava sign-in lands as 'pending'
 * (see the login branch of /api/strava/callback). Before that, the only way to be
 * non-active was to have lost access, so one message covered both. Showing a new
 * runner "your access is not active — an admin can turn it back on" would be the
 * app's first sentence to them, and it would be wrong.
 */
export type Membership = 'active' | 'pending' | 'inactive' | 'none';

/**
 * The values that keep somebody out of the shell. Exported as a list so the layout
 * narrows `me.membership` against it instead of restating the three names inline —
 * that is how a fourth blocking value would get added here and silently let people
 * in there.
 */
export const BLOCKED_MEMBERSHIPS = ['none', 'pending', 'inactive'] as const;
export type BlockedMembership = (typeof BLOCKED_MEMBERSHIPS)[number];

export function membershipFor(
  row: {
    status?: string | null;
    approved?: boolean | null;
  },
  /**
   * Staff or super user. Never pending-blocked (owner rule, 2026-12-02): the
   * approval flag is about runners walking in, and a coach locked out of the app
   * cannot approve anybody. Only revoked access (`status = 'inactive'`) still counts.
   */
  staff = false,
): Exclude<Membership, 'none'> {
  if (staff) return row.status === 'inactive' ? 'inactive' : 'active';
  // Removed by staff: nothing is coming, approved or not. (A removed staff row is not `staff`
  // here: lib/auth/closed-row.)
  if (row.status === 'removed') return 'inactive';
  // Owner rule, 2026-12-02: `approved === false` means NOT in the app, whatever
  // `status` says. It used to read "status wins", which let an `active` row with
  // approved=false read the whole club. Only an explicit false is pending.
  if (row.approved === false) return 'pending';
  if (row.status === 'active') return 'active';
  // `approved` is read as "has this account ever been let in". An undefined — an
  // older deploy, or a select that could not read the column — falls back to
  // 'inactive', which is the answer that promises nothing.
  return 'inactive';
}
