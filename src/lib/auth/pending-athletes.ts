/**
 * Runners the club hasn't let in yet (#77, #86).
 *
 * A pending runner can connect Garmin or Strava before anyone approves them,
 * and from that moment their activities, PRs and challenge progress landed in
 * everyone's feed. Search, leaderboards and standings already filtered on
 * `status = 'active'`; the feed, the athlete pages and the pushes did not.
 *
 * "Pending" is `approved = false` — the same reading as membership.ts: a row
 * that was never let in. A runner who WAS approved and later went inactive is
 * not hidden here; their history stays.
 *
 * The data is kept: once approved, everything they synced shows up.
 */

import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSuperUser, STAFF_ROLES } from '@/lib/constants';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isClosedRow } from '@/lib/auth/closed-row';
import { membershipFor } from '@/lib/auth/membership';

/** Ids of every athlete still waiting for approval. Empty on a read error — never hide the whole feed. */
export async function pendingAthleteIds(supabase: SupabaseClient): Promise<Set<string>> {
  try {
    const { data, error } = await supabase.from('athletes').select('id').eq('approved', false);
    if (error) {
      console.error('pendingAthleteIds:', errorCode(error));
      return new Set();
    }
    return new Set((data || []).map((r: { id: string }) => r.id));
  } catch (err) {
    // A thrown read is the same as an errored one: fail open, never take a whole screen down.
    console.error('pendingAthleteIds:', errorCode(err));
    return new Set();
  }
}

export async function isPendingAthlete(supabase: SupabaseClient, athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  const { data } = await supabase.from('athletes').select('approved').eq('id', athleteId).maybeSingle();
  return (data as { approved?: boolean | null } | null)?.approved === false;
}

/**
 * Drop the feed rows a pending runner wrote. Rows with no author (club
 * announcements) always stay.
 */
export function withoutPendingAuthors<T extends { author_athlete_id?: string | null }>(rows: T[], pending: Set<string>): T[] {
  if (pending.size === 0) return rows;
  return rows.filter(r => !r.author_athlete_id || !pending.has(r.author_athlete_id));
}

/** Whether the caller may still see a pending runner: themselves, or staff approving them. */
export const seesPending = (caller: { isStaff?: boolean; athleteId?: string | null }, targetId: string) =>
  !!caller.isStaff || caller.athleteId === targetId;

/**
 * "Does this ACTOR's action notify anybody?" (follow-up to #481/#482). A pending
 * runner is not in the app, so their like / comment / kudos / mention / RSVP /
 * synced run / race split must not reach another member's phone or inbox.
 *
 * Same reading as requireSession (#482): `membershipFor(row, staffOrSuper)` —
 * `approved = false` is pending, staff and super users never are. Somebody staff
 * removed (lib/auth/closed-row) notifies nobody either, whatever `approved` or their
 * role still says: a run of theirs can still arrive late. Fails OPEN
 * (false) on a read error or a database without the columns: a broken read must
 * not silence the whole club, and requireSession already keeps a pending caller
 * out of every member route.
 */
export async function isPendingActor(supabase: SupabaseClient, athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  try {
    let res = await supabase.from('athletes').select('approved, status, role, extra_roles, is_super_user, email').eq('id', athleteId).maybeSingle();
    // An older database without extra_roles / is_super_user: the primary role still decides.
    if (res.error) res = await supabase.from('athletes').select('approved, status, role, email').eq('id', athleteId).maybeSingle();
    if (res.error || !res.data) return false;
    const row = res.data as { approved?: boolean | null; status?: string | null; role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null; email?: string | null };
    if (isClosedRow(row)) return true;
    const roles = heldRoles(row.role, row.extra_roles);
    const staffOrSuper = STAFF_ROLES.includes(row.role || 'runner') || holdsStaffRole(roles)
      || row.is_super_user === true || isSuperUser(row.email);
    return membershipFor(row, staffOrSuper) === 'pending';
  } catch {
    return false;
  }
}
