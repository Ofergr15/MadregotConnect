import type { notifyStaff } from '@/lib/notifications/staff';

/** One notice to each of the staff in this time, however often the member tries: the days there are to finish it. */
export const TOLD_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** `faces`: stopped at the face data. `rest`: the login is gone, and one of the steps after it failed; which one is in the log.
 * `held`: stopped at the face data before, and the switch is off now. The account is alive, and another try does not help before it is on.
 * `unread`: the login is gone and the face rows were not read; the rest went on. The staff read the same as for `faces`. */
export type Left = 'faces' | 'rest' | 'held' | 'unread';

/** What the staff are told of a member's own deletion that stopped: by the deletion itself, and when the member asks again on the website.
 * The same key from both, so it is one notice in that time. `retry`: another try by the member can finish it. */
export const stoppedNotice = (athleteId: string, retry: boolean, left: Left): Parameters<typeof notifyStaff>[0] => ({
  kind: 'account_delete_request',
  url: `/dashboard/settings?athlete=${athleteId}`,
  tag: `account-delete-stopped-${athleteId}`,
  category: 'management',
  objectId: `${left === 'rest' ? 'rest-after-login' : left === 'held' ? 'faces-held' : retry ? 'faces' : 'faces-after-login'}:${athleteId}`, // a notice of its own: the first one says to try again
  dedupWindowMs: TOLD_FOR_MS,
  copy: (locale) => left === 'rest' ? (locale === 'en'
    ? { title: 'Account deletion not finished', body: 'A member deleted their account from the app, and one of the last steps did not finish. It needs the technical team.' }
    : { title: 'מחיקת חשבון לא הושלמה', body: 'חשבון במועדון נמחק מהאפליקציה, ואחד השלבים האחרונים לא הסתיים. צריך את הצוות הטכני.' }) : left === 'held' ? (locale === 'en'
    ? { title: 'Account deletion not finished', body: 'A member tried again to delete their account, and nothing was deleted: an earlier try stopped at the face data, and the full deletion is switched off now. Do not finish it from the management screens or with SQL: the face data would stay. It needs the technical team.' }
    : { title: 'מחיקת חשבון לא הושלמה', body: 'היה ניסיון נוסף למחוק חשבון, ולא נמחק דבר: ניסיון קודם נעצר בנתוני זיהוי הפנים, והמחיקה המלאה כבויה עכשיו. לא למחוק ממסכי הניהול או ב-SQL, כי נתוני הפנים יישארו. צריך את הצוות הטכני.' }) : locale === 'en'
    ? { title: 'Account deletion not finished', body: 'A request to delete an account came in, and the deletion stopped: the face data was not erased. ' + (retry ? 'Another try by the member finishes it. Do not finish it from the management screens or with SQL: the face data would stay. If it stops again, it needs the technical team.' : 'It needs the technical team.') }
    : { title: 'מחיקת חשבון לא הושלמה', body: 'התקבלה בקשה למחיקת חשבון, והמחיקה נעצרה: נתוני זיהוי הפנים לא נמחקו. ' + (retry ? 'לסיום: ניסיון מחיקה נוסף מהאפליקציה. לא למחוק ממסכי הניהול או ב-SQL, כי נתוני הפנים יישארו. אם זה נעצר שוב, צריך את הצוות הטכני.' : 'צריך את הצוות הטכני.') },
});
