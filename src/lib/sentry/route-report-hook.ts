/**
 * How route code reaches the server's error reporting (capture-5xx.ts). Route bundles hold their own copies of a module, so
 * it goes through globalThis. No imports here: lib/errors/swallowed.ts reads it too.
 */
export const ROUTE_REPORT_HOOK: unique symbol = Symbol.for('madregot.routeReport') as never;

export interface RouteReportHook {
  /** This request's failure is already in Sentry. */
  reported: (err: unknown) => void;
  /** The error behind a code that is about to be logged. */
  noted: (err: unknown, code: string) => void;
  /** The error behind the code in this console.error line, when the same request noted it just now. */
  behind: (args: unknown[]) => NotedError | undefined;
}
export interface NotedError { err: unknown; code: string }

export const routeReportHook = (): RouteReportHook | undefined =>
  (globalThis as { [ROUTE_REPORT_HOOK]?: RouteReportHook })[ROUTE_REPORT_HOOK];
