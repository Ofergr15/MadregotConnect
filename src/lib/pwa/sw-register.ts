/**
 * Register the service worker without leaving a rejected promise unhandled (Sentry MADREGOT-WEB-9,
 * 16.12: Safari on iOS rejects `navigator.serviceWorker.register` — private mode, storage off, a
 * preview host — and SerwistProvider's own `serwist.register()` has no catch, so every such load
 * became an "Error: Rejected" crash report). A refused registration only means no offline cache:
 * the app works without it, so it is logged, not thrown.
 */
export type Registrable = { register: () => Promise<unknown> };

export async function registerServiceWorker(
  sw: Registrable | null | undefined,
  log: (msg: string, err: unknown) => void = (m, e) => console.warn(m, e),
): Promise<boolean> {
  if (!sw) return false;
  try {
    await sw.register();
    return true;
  } catch (err) {
    log('[sw] registration refused; running without offline cache', err);
    return false;
  }
}
