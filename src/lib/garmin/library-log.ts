/**
 * Q-192 follow-up (native#322): garmin-connect prints every HTTP failure itself, with
 * `console.error("ERROR: (<status>), <statusText>, <body JSON>")`, before it throws. When the
 * OAuth2 refresh is refused (ClientAuthorizationException, HTTP 500 in the body) that line is
 * the only error-level output of a failure the sync / wellness / history passes already handle:
 * they flag the athlete needs-reauth (lib/providers/health) and move on. At error level it
 * still paged Sentry: capture-5xx remembers the last console.error of the request and attaches
 * it to any later 5xx, and error-level log lines are what the alerts read.
 *
 * So that one line goes out as a warning instead, with the status only (the body is the
 * provider's, and never needed to act on it). Every other library line is untouched.
 *
 * Installed once at server start, after capture-5xx (src/instrumentation.ts), so it is the
 * outermost console.error wrapper and a downgraded line never reaches the 5xx capture.
 */

/** garmin-connect's HttpClient.handleHttpError line. */
const LIBRARY_HTTP_ERROR = /^ERROR: \((\d{3})\), /;
const REFUSED = /ClientAuthorization/;

/** The status of a garmin-connect "refresh refused" line, or null for any other console.error. */
export function refusedRefreshStatus(args: unknown[]): string | null {
  if (args.length !== 1 || typeof args[0] !== 'string') return null;
  const m = LIBRARY_HTTP_ERROR.exec(args[0]);
  return m && REFUSED.test(args[0]) ? m[1] : null;
}

const INSTALLED = Symbol.for('madregot.garminLibraryLog');

/** Install once per process. Returns the undo, for tests. */
export function installGarminLibraryLogLevel(): () => void {
  const holder = globalThis as { [INSTALLED]?: true };
  if (holder[INSTALLED]) return () => {};
  holder[INSTALLED] = true;

  const originalError = console.error;
  const error: typeof console.error = (...args) => {
    const status = refusedRefreshStatus(args);
    if (status == null) return originalError.apply(console, args);
    console.warn('Garmin credential refused on token refresh (needs reauth, Q-192):', `HTTP ${status}`);
  };
  console.error = error;

  return () => {
    if (console.error === error) console.error = originalError;
    delete holder[INSTALLED];
  };
}
