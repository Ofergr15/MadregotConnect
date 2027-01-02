/**
 * The site's own address, opened by a link, in the site installed on Android.
 *
 * Android hands every link of the site to the installed one, so somebody who was sent the
 * club's address never sees the club's page: they get the sign-in, or the feed of whoever is
 * signed in on the phone. The icon opens on /feed (manifest `start_url`), and the app's own
 * ways to `/` come from a page of ours, so neither counts as a link. iPhone never does this.
 */
export function openedByLink(at: { ua: string; standalone: boolean; entry: string; type: string; referrer: string }): boolean {
  if (!at.standalone || !/android/i.test(at.ua) || at.type === 'reload') return false;
  try {
    const url = new URL(at.entry);
    // A sign-in link, or a sign-in that failed: those ask for the sign-in itself.
    if (url.pathname !== '/' || url.searchParams.has('signin') || url.searchParams.has('strava')) return false;
    return !at.referrer || new URL(at.referrer).origin !== url.origin;
  } catch {
    return false;
  }
}

export function pageOpenedByLink(standalone: boolean): boolean {
  const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  return !!nav && openedByLink({ ua: navigator.userAgent, standalone, entry: nav.name, type: nav.type, referrer: document.referrer });
}
