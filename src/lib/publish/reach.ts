import { readAudience } from './model';

/**
 * A message to named people has no private form on the feed or in the circle: both are the whole club's. So without the
 * push, or with the circle, nothing is published and the sender is told. Until 22.12 it went up club-wide.
 */
export const PEOPLE_NEED_PUSH = {
  code: 'people_need_push',
  error: 'הודעה לאנשים מסוימים יוצאת רק כהתראה לטלפון. בלי התראה היא הייתה עולה לפיד של כל המועדון, ולכן לא פורסם דבר. אפשר להדליק את ההתראה ולשלוח שוב.',
} as const;

/** A message to named people with the push off: refused, whoever sends it and however it arrives. */
export function peopleNeedPush(body: unknown): boolean {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return b.push === false && readAudience(b.audience)?.mode === 'people';
}

/** The circle (עיגול מדרגות) has no audience: it is always the whole club's. */
export const PEOPLE_NO_CIRCLE = {
  code: 'people_no_circle',
  error: 'העיגול גלוי לכל המועדון, ולכן הודעה לאנשים מסוימים לא יכולה לעלות גם בו. לא פורסם דבר. אפשר לבחור רק בפיד, עם התראה לטלפון.',
} as const;

/** A circle asked for with a message to named people. */
export function peopleInCircle(body: unknown): boolean {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return b.audience !== undefined && readAudience(b.audience)?.mode === 'people';
}
