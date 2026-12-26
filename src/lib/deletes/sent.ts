import type { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

type Db = ReturnType<typeof createServerClient>;

/**
 * `delete_sent_refused`: the server does not delete what already left the club or carries something bigger with it: a week that
 * is on a watch, a Podium round or order after "sent", a badge that is a challenge's. Only the club row counts. Not read, or no
 * row = off: every delete as it always was.
 */
export async function sentDeleteRefused(db: Db): Promise<boolean> {
  try {
    const { rows } = await readClubEnablementRows(['delete_sent_refused'], db);
    return resolveClubScope('delete_sent_refused', rows ?? []);
  } catch {
    return false;
  }
}

/** The answers, one place: the website turns `code` into its own words, the app shows `message` as it is. */
export const DELETE_REFUSED = {
  week: { error: 'The week was already sent to watches', code: 'week-sent', message: 'השבוע כבר נשלח לשעונים, ולכן אי אפשר למחוק אותו.' },
  weekUnread: { error: 'Could not check whether the week was sent', code: 'week-sent-unread', message: 'לא הצלחנו לבדוק אם השבוע נשלח לשעונים, ולכן לא נמחק דבר. אפשר לנסות שוב.' },
  round: { error: 'The round was already sent', code: 'round-sent', message: 'הסבב כבר נשלח לפודיום, ולכן אי אפשר למחוק אותו.' },
  order: { error: 'The round of this order was already sent', code: 'order-sent', message: 'הסבב כבר נשלח לפודיום, ולכן אי אפשר למחוק ממנו הזמנה.' },
  badge: { error: 'This badge belongs to a challenge', code: 'badge-has-challenge', message: 'התג שייך לאתגר, ולכן אי אפשר למחוק אותו לבד. כשמוחקים את האתגר, גם התג נמחק.' },
} as const;
