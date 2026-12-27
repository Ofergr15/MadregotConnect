import { NextResponse } from 'next/server';

/**
 * One CRON_SECRET gate for the legacy crons (ROLE-AUDIT S14).
 *
 * Before: `if (cronSecret) { ...check... }`, so a deployment where CRON_SECRET was unset or
 * lost let anyone fire mails, pushes and syncs. Now a production build with no secret fails
 * CLOSED (401), like race-live, retention, your-week and week-summary-push already did.
 * Outside production (local dev, tests) an unset secret keeps the old open behaviour so
 * `curl localhost/api/cron/tick` still works; a set secret is always enforced.
 *
 * Returns the 401 response to send, or null when the call may go on.
 */
export function cronAuthDenied(request: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV !== 'production') return null;
    return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
  }
  if (request.headers.get('authorization') === `Bearer ${secret}`) return null;
  return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
}
