// Patrick installs as its own home-screen app on the same origin as the club app. Its
// sign-in goes through the club's /welcome flow, which lands on /feed — inside the
// Patrick icon. Two marks bring it back:
//  - PATRICK_APP_KEY (sticky): set when the page is opened from the Patrick icon
//    (start_url carries ?app=patrick). On iOS each home-screen web app has its own
//    storage, so this marks *that* container only; the club app never sees it. The
//    (app) shell sends a standalone container carrying it back to /patrick, every time.
//  - PATRICK_RETURN_KEY (one-shot, 10 min): set by the sign-in button, for a browser tab.
export const PATRICK_RETURN_KEY = 'mc_patrick_return';
export const PATRICK_APP_KEY = 'mc_patrick_app';
export const PATRICK_RETURN_TTL_MS = 10 * 60_000;

type Store = Pick<Storage, 'getItem' | 'removeItem'>;
const ls = (): Store | null => (typeof localStorage === 'undefined' ? null : localStorage);

export function takePatrickReturn(now = Date.now(), store: Store | null = ls()): boolean {
  if (!store) return false;
  const v = Number(store.getItem(PATRICK_RETURN_KEY));
  if (!v) return false;
  store.removeItem(PATRICK_RETURN_KEY);
  return now - v >= 0 && now - v < PATRICK_RETURN_TTL_MS;
}

/** True when the club shell should hand this window back to Patrick. */
export function shouldReturnToPatrick(env: { standalone: boolean; now?: number }, store: Store | null = ls()): boolean {
  if (!store) return false;
  if (env.standalone && store.getItem(PATRICK_APP_KEY) === '1') return true;
  return takePatrickReturn(env.now ?? Date.now(), store);
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}
