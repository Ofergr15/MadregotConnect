import * as Sentry from '@sentry/nextjs';

/** Set by capture-5xx.ts: tells it this request's failure is already in Sentry. */
export const ROUTE_REPORT_HOOK: unique symbol = Symbol.for('madregot.routeReport') as never;
export interface RouteReportHook { reported: (err: unknown) => void }

/** The `route` tag: `/api/admin/entry-queue` → `admin/entry-queue`. */
export const routeTag = (path: string): string => path.replace(/^\/api\//, '');

/**
 * Report a route's failure by hand. Since Q-052 any JSON 5xx is captured without this
 * (capture-5xx.ts); call it when the answer is not JSON (`new Response(...)`), or to
 * attach `extra`. The automatic capture then skips the same failure.
 *
 * `extra` is for ids and counts. Never pass a request body, a token or an email.
 */
export function reportRouteError(
  route: string,
  err: unknown,
  extra?: Record<string, string | number | boolean | null>,
  status = 500,
): void {
  try {
    Sentry.captureException(err instanceof Error ? err : new Error(String((err as { message?: unknown })?.message ?? err)), {
      tags: { route, status: String(status) },
      ...(extra ? { extra } : {}),
    });
    (globalThis as { [ROUTE_REPORT_HOOK]?: RouteReportHook })[ROUTE_REPORT_HOOK]?.reported(err);
  } catch {
    // Reporting must never be the reason the route fails.
  }
}
