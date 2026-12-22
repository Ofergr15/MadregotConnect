import { createHash, timingSafeEqual } from 'crypto';

/**
 * The one check every /api/cron/* route runs on its caller.
 *
 * Vercel calls a cron with `Authorization: Bearer $CRON_SECRET`, and the GitHub Actions
 * workflows send the same header. Every route asks this one function, so the rule cannot
 * differ from one scheduled job to the next.
 *
 * Rules, the same for every route:
 *  - CRON_SECRET must be set. With none, nothing is authorised: a job that sends pushes,
 *    mails or deletes data never runs for an anonymous caller.
 *  - The header must be exactly `Bearer <secret>`, compared in constant time (both
 *    sides hashed first, so the comparison length never depends on the secret).
 *
 * `cronGuard.test.ts` fails if a route under app/api/cron compares the header itself.
 */
export function isAuthorizedCron(request: Request, env: Record<string, string | undefined> = process.env): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const presented = request.headers.get('authorization');
  if (!presented) return false;
  const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();
  return timingSafeEqual(digest(presented), digest(`Bearer ${secret}`));
}
