import { createHash, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';

/**
 * The caller check for every /api/cron/* route. Vercel calls a cron with
 * `Authorization: Bearer $CRON_SECRET`, and the GitHub Actions workflows send the same
 * header. `cronGuard.test.ts` fails if a cron route compares the header itself.
 */

/**
 * True only when CRON_SECRET is set and the header is exactly `Bearer <secret>`, compared in
 * constant time (both sides hashed first, so the comparison length never depends on the
 * secret). With no secret configured, no caller is authorised, in any environment.
 */
export function isAuthorizedCron(request: Request, env: Record<string, string | undefined> = process.env): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const presented = request.headers.get('authorization');
  if (!presented) return false;
  const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();
  return timingSafeEqual(digest(presented), digest(`Bearer ${secret}`));
}

/**
 * One CRON_SECRET gate for the legacy crons (ROLE-AUDIT S14).
 *
 * Before: `if (cronSecret) { ...check... }`, so a deployment where CRON_SECRET was unset or
 * lost let anyone fire mails, pushes and syncs. Now a production build with no secret fails
 * CLOSED (401), like race-live, retention, your-week and week-summary-push already did.
 * Outside production (local dev, tests) an unset secret keeps the old open behaviour so
 * `curl localhost/api/cron/tick` still works; a set secret is always enforced, through
 * isAuthorizedCron.
 *
 * Returns the 401 response to send, or null when the call may go on.
 */
export function cronAuthDenied(request: Request): NextResponse | null {
  if (!process.env.CRON_SECRET && process.env.NODE_ENV !== 'production') return null;
  if (isAuthorizedCron(request)) return null;
  return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
}
