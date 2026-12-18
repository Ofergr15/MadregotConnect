/**
 * Which client made a request: the native iOS app, the installed PWA, a browser tab, or unknown (Q-197, T-68).
 *
 * Used to split client_events, bug reports and Sentry server events by platform, nothing else. It is a
 * LABEL FOR COUNTING, never an input to an auth or security decision: the User-Agent and the display-mode
 * header are both whatever the client chose to send.
 *
 *  - 'ios-app': the User-Agent starts with `Madregot/<build>`. The native app sets no User-Agent of its own
 *    (no `User-Agent` / `httpAdditionalHeaders` anywhere in native-private ios/, checked 18.12), so URLSession
 *    sends its default, `<CFBundleName>/<CFBundleVersion> CFNetwork/<v> Darwin/<v>`, and the bundle name is
 *    the target name, `Madregot`. Not yet checked against a real request log, so `CFNetwork` is NOT required:
 *    `Madregot/512` alone also counts.
 *  - 'pwa' / 'web': every other User-Agent. The PWA says how it was opened in `x-display-mode` (or a body field
 *    the route passes in): `standalone`, `fullscreen` or `minimal-ui` is the installed app, `browser` is a tab.
 *    Absent or unrecognised means 'web'.
 *  - 'unknown': no User-Agent at all.
 */

export type ClientPlatform = 'ios-app' | 'pwa' | 'web' | 'unknown';

export const CLIENT_PLATFORMS: readonly ClientPlatform[] = ['ios-app', 'pwa', 'web', 'unknown'];

/** The header the PWA sends with `standalone` or `browser`. */
export const DISPLAY_MODE_HEADER = 'x-display-mode';

/** `Madregot/<build>` at the very start, then a space (CFNetwork/…) or the end. */
const NATIVE_UA = /^Madregot\/[0-9A-Za-z._-]+(?:\s|$)/;

const INSTALLED_MODES = new Set(['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']);

/** A Fetch `Headers`, or the plain record Node and Next's onRequestError hand over. */
export type HeaderSource = Headers | Record<string, string | string[] | undefined | null>;

export function headerValue(headers: HeaderSource | null | undefined, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name);
  const record = headers as Record<string, string | string[] | undefined | null>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name);
  const raw = key === undefined ? undefined : record[key];
  if (Array.isArray(raw)) return raw[0] ?? null;
  return typeof raw === 'string' ? raw : null;
}

/** `standalone` → true, `browser` → false, anything else → null (not said). */
export function isInstalledDisplayMode(mode: string | null | undefined): boolean | null {
  if (typeof mode !== 'string') return null;
  const m = mode.trim().toLowerCase();
  if (INSTALLED_MODES.has(m)) return true;
  if (m === 'browser') return false;
  return null;
}

/** Just the User-Agent half: is this the native app? */
export function isNativeAppUserAgent(ua: string | null | undefined): boolean {
  return typeof ua === 'string' && NATIVE_UA.test(ua.trim());
}

/**
 * Classify a request. `displayMode` is for a route that read it from the body; the header wins when both
 * are there, because the header is what every request from the PWA's reporter carries.
 */
export function clientPlatform(
  req: { headers: HeaderSource } | null | undefined,
  displayMode?: string | null,
): ClientPlatform {
  const ua = headerValue(req?.headers, 'user-agent')?.trim() || '';
  if (!ua) return 'unknown';
  if (isNativeAppUserAgent(ua)) return 'ios-app';
  const installed = isInstalledDisplayMode(headerValue(req?.headers, DISPLAY_MODE_HEADER))
    ?? isInstalledDisplayMode(displayMode);
  return installed ? 'pwa' : 'web';
}
