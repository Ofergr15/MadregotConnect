import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Constant-time: both sides are hashed first, so neither the length nor the first wrong character shows in the timing. */
function sameText(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * The one CRON_SECRET gate of every /api/cron route (ROLE-AUDIT S14; cronGuard.test.ts fails for a route without it).
 *
 * Before: `if (cronSecret) { ...check... }`, so a deployment where CRON_SECRET was unset or
 * lost let anyone fire mails, pushes and syncs. Now a production build with no secret fails
 * CLOSED (401).
 * Outside production (local dev, tests) an unset secret keeps the old open behaviour so
 * `curl localhost/api/cron/tick` still works; a set secret is always enforced.
 * `requireSecret` keeps a job closed there too (race-live, retention, scheduled-composer,
 * week-summary-push, your-week: they delete, or answer with members' data).
 *
 * Returns the 401 response to send, or null when the call may go on.
 */
export function cronAuthDenied(request: Request, opts: { requireSecret?: boolean } = {}): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV !== 'production' && !opts.requireSecret) return null;
    return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
  }
  if (sameText(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) return null;
  return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
}
