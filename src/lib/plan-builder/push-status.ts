import { SEND_RUNNING } from '@/lib/watch/send-words';
import { PUSH_BACKOFF_BASE_SEC, PUSH_BACKOFF_MAX_SEC } from './constants';

/** Garmin was down, the send is tried again by itself. Kept on the line until it is sent, also when a person has to send it (feature plan_push_down_retry). */
export const GARMIN_DOWN = 'garmin_down';

export type PushState = 'pending' | 'sent' | 'failed' | 'reconnect' | 'backoff' | 'skipped';

/**
 * Garmin's answer was a 429: garmin-connect's "ERROR: (429), ...", axios' "status code 429", "HTTP 429". By the
 * status alone: "rate" is also in "generated", and 429 in a workout's id, on the page of any other failure.
 */
const TOO_MANY_REQUESTS = /^error: \(429\)|\bstatus code 429\b|\bhttp 429\b/;

/** Map a pushWeekToAthlete error string to a status the coach can act on. */
export function classifyPushError(err: string | null | undefined): { state: PushState; code: string } {
  const e = (err || '').toLowerCase();
  // Another send for this runner and day has not finished (lib/watch/send-lock.ts): tried again by itself.
  if (e.startsWith(SEND_RUNNING)) return { state: 'backoff', code: 'send_running' };
  if (/not connected|no garmin|garmin_auth/.test(e)) return { state: 'reconnect', code: 'not_connected' };
  if (/401|403|expired|unauthori|invalid token|oauth|login/.test(e)) return { state: 'reconnect', code: 'auth_expired' };
  if (TOO_MANY_REQUESTS.test(e)) return { state: 'backoff', code: 'rate_limited' };
  return { state: 'failed', code: 'unknown' };
}

/** The code the coach's screen reads. A line that keeps GARMIN_DOWN and waits for the runner's own Garmin still says "connect again". */
export function reasonCode(state: string, code: string | null): string | null {
  return state === 'reconnect' && code === GARMIN_DOWN ? 'auth_expired' : code;
}

/**
 * When the send that the clock tries again began, kept at the end of the line's `error` (no column of its own). Only with
 * `watch_new_before_old`: a copy recorded since then is this send's own work, and is not done again (lib/garmin/push-week.ts).
 */
const SINCE = / ?\[since (\S+)\]$/;
export const withSince = (error: string | null, since: string) => `${error ?? ''} [since ${since}]`.trim();
export const sinceOf = (error: string | null | undefined): string | null => SINCE.exec(error ?? '')?.[1] ?? null;
export const withoutSince = (error: string | null): string | null => (error && SINCE.test(error) ? error.replace(SINCE, '') || null : error);

/**
 * Begins a sent line's `error` when that send put no workout on the watch (no column of its own). First, because what follows it
 * is read to its end. A line written before this says nothing of it, except beside a workout that stayed (NOTHING_NEW).
 */
const NO_WORKOUT = 'no workout sent';
/** Ends what a sent line says of a workout that stayed, when that send had nothing new for the watch. */
export const NOTHING_NEW = ' (nothing new)';
export const withNoWorkout = (error: string | null): string => (error ? `${NO_WORKOUT}; ${error}` : NO_WORKOUT);
export const sentNoWorkout = (state: string, error: string | null | undefined): boolean =>
  state === 'sent' && !!error && (error.startsWith(NO_WORKOUT) || error.split('; ').some((x) => x.endsWith(NOTHING_NEW)));

export function nextRetryAt(attempts: number, now = Date.now()): string {
  const sec = Math.min(PUSH_BACKOFF_MAX_SEC, PUSH_BACKOFF_BASE_SEC * 2 ** Math.max(0, attempts - 1));
  return new Date(now + sec * 1000).toISOString();
}
