import * as Sentry from '@sentry/nextjs';

/**
 * Client API failures, to Sentry. Before 2026-12-15 a GET the app made through
 * useApi could fail and leave nothing anywhere — the entry queue's first-load
 * error was only known because the owner saw it.
 *
 * Only the PATH and the status travel: the query string can carry ids and dates,
 * and the body, the token and any email never leave. One report per path per
 * minute, so a screen retrying a dead route can't flood the project.
 */
export const CLIENT_REPORT_WINDOW_MS = 60_000;
const lastSent = new Map<string, number>();

export function apiPath(url: string): string {
  try {
    return new URL(url, 'http://x').pathname;
  } catch {
    return String(url).split('?')[0];
  }
}

/** True when a report was sent; false when rate-limited. */
export function reportClientFetchError(url: string, status: number | 'timeout', now = Date.now()): boolean {
  const path = apiPath(url);
  const prev = lastSent.get(path);
  if (prev !== undefined && now - prev < CLIENT_REPORT_WINDOW_MS) return false;
  lastSent.set(path, now);
  try {
    Sentry.captureMessage(`API ${status} ${path}`, {
      level: 'warning',
      tags: { kind: 'client-api', path, status: String(status) },
    });
  } catch {
    // never the reason a request fails
  }
  return true;
}

/** Tests only. */
export function resetClientFetchReports(): void {
  lastSent.clear();
}
