import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { SELF_DELETE_BLOCKED_REASON, SELF_DELETE_UNFINISHED_REASON } from '@/lib/account/self-delete';
import type { NotificationLocale } from '@/lib/notifications/locale';

type Db = ReturnType<typeof createServerClient>;

/** A deletion in the app takes a minute at most: after this nobody is working on it any more. */
export const LEFT_OPEN_AFTER_MS = 60 * 60 * 1000;

/**
 * A member's own deletion can be cut off (the process killed, the time limit) after the login was ended. Its request then stays
 * open, and the route that would have told the staff is gone. How many of those there are now: a number only, no ids and no names.
 *
 * Only rows that carry the server's own reason. A request somebody wrote to the staff is not one of them.
 * The age is from the later of the two dates: a request from long ago that the deletion opened again keeps its `created_at`,
 * and `anonymise_athlete` dated its `handled_at` a moment before.
 *
 * Reads only: nothing is deleted, retried or closed. null = the switch (`deletion_left_open_notice`) is off. A failed read throws.
 */
export async function selfDeletionsLeftOpen(db: Db, now: Date): Promise<number | null> {
  if (!(await clubSwitchOn('deletion_left_open_notice', db))) return null;
  const { data, error } = await db.from('account_deletion_requests').select('created_at, handled_at')
    .eq('status', 'pending').in('reason', [SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_BLOCKED_REASON]);
  if (error) throw error;
  const before = now.getTime() - LEFT_OPEN_AFTER_MS;
  return ((data ?? []) as Array<{ created_at: string; handled_at: string | null }>)
    .filter((r) => Math.max(Date.parse(r.created_at), r.handled_at ? Date.parse(r.handled_at) : 0) < before).length;
}

export function leftOpenCopy(locale: NotificationLocale, n: number): { title: string; body: string } {
  if (locale === 'en') {
    return { title: 'Account deletion not finished', body: `${n === 1 ? 'One account deletion' : `${n} account deletions`} from the app did not finish for more than an hour. It needs the technical team.` };
  }
  return { title: 'מחיקת חשבון לא הושלמה', body: `${n === 1 ? 'מחיקת חשבון אחת מהאפליקציה לא הסתיימה' : `${n} מחיקות חשבון מהאפליקציה לא הסתיימו`} כבר יותר משעה. צריך את הצוות הטכני.` };
}
