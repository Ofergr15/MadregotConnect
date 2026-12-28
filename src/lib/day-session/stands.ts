import { PeopleNotRead } from '@/lib/notifications/people-not-read';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/** What the question about a session's message is kept as being about (item 142). Its group ends with it, as that of a send to the watches does. */
export const aboutSession = (date: string) => `day-session:${date}`;
export const LATE_KIND = 'day_session_late';
const ABOUT = /:day-session:(\d{4}-\d{2}-\d{2})$/;
/** The row and the question are stamped by two clocks. */
const CLOCKS_MS = 3 * 60_000;

/**
 * Asked right before an approved message about a one-day session goes out: is that session still there? Its own message: still published, and not
 * taken down and published anew since. The "coach is late" notice: published, and that notice stands. A send to the watches: the same row.
 * Another message: yes. Not read = PeopleNotRead, and nothing is sent.
 */
export async function sessionStands(db: Db, q: { kind: string; group: string; createdAt: string }): Promise<boolean> {
  const date = ABOUT.exec(q.group)?.[1];
  if (!date) return true;
  const late = q.kind === LATE_KIND;
  const { data, error } = await db.from('day_sessions').select(late ? 'published_at, late_at' : 'published_at, created_at').eq('session_date', date).maybeSingle();
  if (error) throw new PeopleNotRead('whether a one-day session is still there', error);
  const row = data as { published_at: string | null; created_at?: string | null; late_at?: string | null } | null;
  if (!row || ((late || q.kind === 'day_session') && !row.published_at) || (late && !row.late_at)) return false;
  const from = late ? row.late_at : q.kind === 'day_session' ? row.published_at : row.created_at;
  return !(Date.parse(from ?? '') > Date.parse(q.createdAt) + CLOCKS_MS);
}
