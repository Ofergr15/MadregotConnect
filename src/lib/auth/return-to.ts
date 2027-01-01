import { safeTarget } from '@/lib/open-in-app';

/**
 * A link to a page inside, opened by somebody who is not signed in (Ofer, 1.1.2027: "I open the link and it is the home
 * page"): the page is kept here while they sign in, and the sign-in ends on it. Only a path on this site, only in this
 * tab, used once, and forgotten after half an hour. What a person may open there is still decided by the page itself.
 */
const KEY = 'mc:return-to';
const KEEP_MS = 30 * 60 * 1000;
/** Where a sign-in lands anyway, by lib/auth/landing: the installed site's own first address. */
const HOME = '/feed';

export function rememberReturnTo(path: string): void {
  if (path === HOME || safeTarget(path) !== path) return;
  try { sessionStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() })); } catch { /* private mode: the usual first screen */ }
}

export function forgetReturnTo(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ }
}

/** The page that was asked for, else `usual`. Reading it also forgets it. */
export function returnToOr(usual: string): string {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) || 'null') as { path?: unknown; at?: unknown } | null;
    forgetReturnTo();
    if (!kept || typeof kept.path !== 'string' || typeof kept.at !== 'number' || Date.now() - kept.at > KEEP_MS) return usual;
    return safeTarget(kept.path) === kept.path ? kept.path : usual;
  } catch { return usual; }
}
