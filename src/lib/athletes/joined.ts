import type { SupabaseClient } from '@supabase/supabase-js';
import { isRunType } from '@/lib/activities/sport';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

export interface JoinDates { approved_at?: string | null; created_at?: string | null }

/** An approval this long after the account was made is not taken for the one that let them in. */
export const JOIN_APPROVAL_DAYS = 30;

/**
 * `approved_at`, when it can be trusted to be the start of this membership; else null.
 *
 * It is not stored for everybody (whoever was active before migration 009, a coach's named invite), and it is written
 * again when a member of long standing is approved once more (api/admin/registrations/approve matches the account by
 * its address). No row says which of the two it is, so only an approval soon after the account was made counts: a wrong
 * null keeps every day as it always was, a wrong date would wipe out weeks that were theirs.
 */
export function joiningApproval(a: JoinDates | null | undefined): string | null {
  if (!a?.approved_at || !a.created_at) return null;
  const wait = Date.parse(a.approved_at) - Date.parse(a.created_at);
  return wait <= JOIN_APPROVAL_DAYS * 86_400_000 ? a.approved_at : null; // NaN: null
}

/**
 * The day somebody joined the club, for "was this training day theirs": the days before it are
 * not missed and not planned for them; the day itself is.
 *
 * The approval date, when it is the one that let them in (`joiningApproval`), else the day the
 * account was made, which is then all that is known.
 */
export function joinedOn(a: JoinDates | null | undefined): string | null {
  const at = joiningApproval(a) ?? a?.created_at;
  const t = at ? new Date(at) : null;
  return t && !Number.isNaN(t.getTime()) ? israelToday(t) : null;
}

/** One member's. null = not known (or not read), and then every day counts, as it did before. */
export async function loadJoinedOn(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { data, error } = await db.from('athletes').select('approved_at, created_at').eq('id', athleteId).maybeSingle();
  if (error) {
    console.error('[joined] the join date was not read:', errorCode(error));
    return null;
  }
  return joinedOn(data as Parameters<typeof joinedOn>[0]);
}

/**
 * The week's planned sessions that were theirs, for a coach's screens: from the day they joined on, and in the week
 * they joined an earlier day they did run on, the same as the runner's own summary and the app show. Pure.
 */
export function plannedSince<T extends { date: string }>(joined: string | null, weekEnd: string, planned: T[], runs: ReadonlyArray<{ date: string; distance: number; activityType?: string | null }>): T[] {
  if (!joined) return planned;
  return planned.filter((p) => p.date >= joined || (weekEnd >= joined && runs.some((r) => r.date === p.date && r.distance > 0 && isRunType(r.activityType))));
}
