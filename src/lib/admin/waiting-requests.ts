import type { createServerClient } from '@/lib/supabase/server';

/**
 * Which pending join requests are somebody WAITING for a decision — one rule for every list and every
 * count (staff bug 6: the badge said 1 while the list it opened had 24 rows).
 *
 *  - `club-backfill` rows (migration 090) are bookkeeping for people who were members already.
 *  - A request whose person is already approved is bookkeeping too; approval-sync closes it later.
 *
 * A read that fails THROWS: callers answer an error or null, never a 0 that says "nobody is waiting".
 */
type Db = Pick<ReturnType<typeof createServerClient>, 'from'>;

export const BACKFILL_SOURCE = 'club-backfill';

export interface RequestRow { athlete_id?: string | null; source?: string | null }

export function isWaitingRequest(r: RequestRow, approvedIds: ReadonlySet<string>): boolean {
  return r.source !== BACKFILL_SOURCE && !(r.athlete_id && approvedIds.has(r.athlete_id));
}

/** The pending rows that wait, in the order given. Reads only who of them is approved. */
export async function onlyWaiting<T extends RequestRow>(db: Db, rows: T[]): Promise<T[]> {
  const ids = [...new Set(rows.map((r) => r.athlete_id).filter((x): x is string => !!x))];
  if (!ids.length) return rows.filter((r) => isWaitingRequest(r, new Set()));
  const { data, error } = await db.from('athletes').select('id, approved').in('id', ids);
  if (error) throw error;
  const approved = new Set(((data ?? []) as Array<{ id: string; approved: boolean | null }>).filter((a) => a.approved === true).map((a) => a.id));
  return rows.filter((r) => isWaitingRequest(r, approved));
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
