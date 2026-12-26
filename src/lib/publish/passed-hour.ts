/**
 * The hour a message was asked to go out at (`scheduleAt` of POST /api/admin/publish/message). One that has passed is never
 * read as "now": until 26.12 it was, and a message written for the evening and approved the next day went out at once.
 * The app has these very words in both its languages: reworded only here, its English readers would get a general line.
 */
export const HOUR_PASSED = {
  code: 'schedule_passed',
  error: 'השעה שנבחרה כבר עברה או קרובה מדי, ולכן לא נשלח דבר. אפשר לבחור שעה אחרת או לפרסם עכשיו.',
} as const;

/** The same refusal when it is not known whether an earlier try of the message is waiting: it does not say that nothing was sent.
 *  `unsure: true` tells it apart, for an app that has its own words. */
export const HOUR_PASSED_UNSURE = {
  code: HOUR_PASSED.code,
  unsure: true,
  error: 'השעה שנבחרה כבר עברה או קרובה מדי, ולא ברור אם ההודעה כבר נשמרה לשליחה בניסיון קודם. כדאי לבדוק בהודעות המתוזמנות לפני שמפרסמים עכשיו.',
} as const;

/** Its hour is still ahead, and the same is not known: nothing is added, or everybody could get it twice. */
export const SAVED_UNSURE = {
  code: 'earlier_try_unsure',
  unsure: true,
  error: 'לא ברור אם ההודעה כבר נשמרה לשליחה בניסיון קודם, ולכן היא לא נשמרה עכשיו. כדאי לבדוק בהודעות המתוזמנות לפני שמנסים שוב.',
} as const;

/** Closer than this, the scheduled-send job may already be past it. */
const LEAD_MS = 60_000;

/** null = no hour was sent: it goes out now. `passed` also for one that is not a time: what was meant is not known. */
export function sendHour(body: unknown, now: number = Date.now()): string | null | 'passed' {
  const raw = (body && typeof body === 'object' ? (body as Record<string, unknown>) : {}).scheduleAt;
  if (raw === undefined || raw === null || raw === '') return null;
  const at = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return at > now + LEAD_MS ? new Date(at).toISOString() : 'passed';
}

/** The same request without its hour, for somebody who said "send now". */
export function withoutHour(body: unknown): unknown {
  const rest = { ...(body as Record<string, unknown>) };
  delete rest.scheduleAt;
  return rest;
}
