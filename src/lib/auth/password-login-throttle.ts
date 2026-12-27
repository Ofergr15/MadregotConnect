/**
 * Best-effort throttle for POST /api/admin/login (the shared ADMIN_PASSWORD path).
 *
 * Module-scope state resets on a cold start, so it is not a hard guarantee on Vercel, but a
 * warm instance handles many consecutive requests, which is what a brute-force script makes.
 *
 * Two counters (ROLE-AUDIT S13):
 *  - per email: MAX_ATTEMPTS wrong passwords for one email in the window → 429 for that email;
 *  - global: the password is ONE shared secret, so a per-email counter alone let a script guess
 *    it by naming a new email on every try. Past MAX_GLOBAL_FAILURES wrong passwords in the
 *    window (any email) the password path answers 429 for everybody until the window ends. The
 *    email-code and Strava logins are not touched.
 */
export const MAX_ATTEMPTS = 5;
export const MAX_GLOBAL_FAILURES = 20;
export const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_EMAILS = 5000;

const attemptsByEmail = new Map<string, { count: number; windowStart: number }>();
const globalFailures = { count: 0, windowStart: 0 };

export function isThrottled(email: string, now = Date.now()): boolean {
  if (now - globalFailures.windowStart <= WINDOW_MS && globalFailures.count >= MAX_GLOBAL_FAILURES) return true;
  const entry = attemptsByEmail.get(email);
  if (!entry || now - entry.windowStart > WINDOW_MS) return false;
  return entry.count >= MAX_ATTEMPTS;
}

export function recordFailedAttempt(email: string, now = Date.now()): void {
  if (now - globalFailures.windowStart > WINDOW_MS) Object.assign(globalFailures, { count: 1, windowStart: now });
  else globalFailures.count++;
  const entry = attemptsByEmail.get(email);
  if (!entry || now - entry.windowStart > WINDOW_MS) attemptsByEmail.set(email, { count: 1, windowStart: now });
  else entry.count++;
  // Keyed by attacker-chosen emails: never let it grow without bound on a warm instance.
  if (attemptsByEmail.size > MAX_TRACKED_EMAILS) {
    for (const [k, v] of attemptsByEmail) if (now - v.windowStart > WINDOW_MS) attemptsByEmail.delete(k);
    if (attemptsByEmail.size > MAX_TRACKED_EMAILS) attemptsByEmail.clear();
  }
}

/** A right password clears that email's counter (not the global one: those guesses happened). */
export function clearAttempts(email: string): void {
  attemptsByEmail.delete(email);
}

/** Tests only. */
export function resetLoginThrottle(): void {
  attemptsByEmail.clear();
  Object.assign(globalFailures, { count: 0, windowStart: 0 });
}
