import { timingSafeEqual } from 'node:crypto';
import { looksLikeAthleteId } from '@/lib/auth/view-as';

/**
 * The key of the hourly check (scripts/smoke-prod.mjs), instead of a sign-in: `Authorization: Bearer check_<key>`.
 * It reads the few pages below as the check's own account, and nothing else. No setting = there is no such key.
 *   SITE_CHECK_KEY         at least 32 characters
 *   SITE_CHECK_ATHLETE_ID  the check's own account
 */
const PREFIX = 'check_';
const PAGES = [/^\/api\/auth\/me$/, /^\/api\/plan-builder\/weeks\/\d{4}-\d{2}-\d{2}$/, /^\/api\/feed$/, /^\/api\/dashboard\/weekly$/];

/** null = not this key (go on as always); 'refused' = the key, for something it does not open; else the account's id. */
export function siteCheckAccount(token: string, method: string, path: string): string | 'refused' | null {
  const key = process.env.SITE_CHECK_KEY;
  const account = process.env.SITE_CHECK_ATHLETE_ID;
  if (!token.startsWith(PREFIX) || !key || key.length < 32 || !looksLikeAthleteId(account)) return null;
  const given = Buffer.from(token.slice(PREFIX.length));
  const wanted = Buffer.from(key);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  return method === 'GET' && PAGES.some((p) => p.test(path)) ? account : 'refused';
}
