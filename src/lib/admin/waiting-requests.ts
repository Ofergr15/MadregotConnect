import type { createServerClient } from '@/lib/supabase/server';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { isRemoved } from '@/lib/admin/entry-queue';

/**
 * Which pending join requests are somebody WAITING for a decision — one rule for every list and every
 * count (staff bug 6: the badge said 1 while the list it opened had 24 rows).
 *
 *  - `club-backfill` rows (migration 090) are bookkeeping for people who were members already.
 *  - A request whose person is already approved is bookkeeping too; approval-sync closes it later.
 *  - …unless staff REMOVED them (`approved` stays true then): that request asks to come back, so it waits.
 *    A deleted account does not: there is nobody to let in.
 *
 * A read that fails THROWS: callers answer an error or null, never a 0 that says "nobody is waiting".
 */
type Db = Pick<ReturnType<typeof createServerClient>, 'from'>;

export const BACKFILL_SOURCE = 'club-backfill';

export interface RequestRow { athlete_id?: string | null; source?: string | null }

/** What the rule needs of an athletes row. Read with `WAITING_ATHLETE_COLUMNS`. */
export interface AthleteStanding { id: string; email?: string | null; status?: string | null; approved?: boolean | null }
export const WAITING_ATHLETE_COLUMNS = 'id, email, status, approved';

/** Taken out of the club by staff, and a person who can still ask to come back (not a deleted account). */
export function canAskBack(a: AthleteStanding): boolean {
  return isRemoved(a) && !hasDeletedAddress(a);
}

/** Of these people, the ones whose open request is only bookkeeping. */
export function settledIds(athletes: readonly AthleteStanding[]): Set<string> {
  return new Set(athletes.filter((a) => a.approved === true && !canAskBack(a)).map((a) => a.id));
}

export function isWaitingRequest(r: RequestRow, settled: ReadonlySet<string>): boolean {
  return r.source !== BACKFILL_SOURCE && !(r.athlete_id && settled.has(r.athlete_id));
}

/** The pending rows that wait, in the order given. Reads only how each of them stands. */
export async function onlyWaiting<T extends RequestRow>(db: Db, rows: T[]): Promise<T[]> {
  const ids = [...new Set(rows.map((r) => r.athlete_id).filter((x): x is string => !!x))];
  if (!ids.length) return rows.filter((r) => isWaitingRequest(r, new Set()));
  const { data, error } = await db.from('athletes').select(WAITING_ATHLETE_COLUMNS).in('id', ids);
  if (error) throw error;
  const settled = settledIds((data ?? []) as AthleteStanding[]);
  return rows.filter((r) => isWaitingRequest(r, settled));
}

/** How many wait, and how many whole days the oldest has. */
export async function countWaiting(db: Db, now = Date.now()): Promise<{ join: number; oldestDays: number }> {
  const { data, error } = await db.from('signup_requests').select('id, created_at, athlete_id, source')
    .eq('status', 'pending').order('created_at');
  if (error) throw error;
  const waiting = await onlyWaiting(db, (data ?? []) as Array<{ id: string; created_at: string; athlete_id: string | null; source: string | null }>);
  return {
    join: waiting.length,
    oldestDays: waiting.length ? Math.floor((now - new Date(waiting[0].created_at).getTime()) / 86_400_000) : 0,
  };
}
