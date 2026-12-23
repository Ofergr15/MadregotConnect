import { invalidateRoster } from '@/lib/coach/roster-cache';

// Its own file because it drops the staff roster's cache (server only), while
// lib/auth/account-inactive is read by the join pages in the browser too.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

/**
 * Staff let a removed person in again with a link (a request approved, the join link sent again):
 * 'removed' becomes 'invited', so the link and the sign-in work — or 'active', for somebody who
 * signed in before and needs no link. Call it from a staff action only. True = this call reopened it.
 * Never a deleted account's row (`deleted+<id>@invalid`): that person signs up anew.
 */
export async function reopenForInvite(db: Db, who: { id: string } | { email: string }, to: 'invited' | 'active' = 'invited'): Promise<boolean> {
  const q = db.from('athletes').update({ status: to }).eq('status', 'removed');
  const { data, error } = await ('id' in who ? q.eq('id', who.id).neq('email', `deleted+${who.id}@invalid`) : q.eq('email', who.email)).select('id');
  invalidateRoster();
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}
