import * as Sentry from '@sentry/nextjs';
import { errorFields } from '@/lib/observability/log';
import { messageTemplate } from '@/lib/observability/message-template';
import { routeReportHook } from './route-report-hook';

/** The `route` tag: `/api/admin/entry-queue` → `admin/entry-queue`. */
export const routeTag = (path: string): string => path.replace(/^\/api\//, '');

/**
 * This request's failure is already in Sentry, or was left out on purpose: the 5xx it answers next is
 * not a second event. Call it last before the answer; an error logged after it still reports.
 */
export function failureAccountedFor(err: unknown): void {
  try {
    routeReportHook()?.reported(err);
  } catch {
    // Reporting must never be the reason the route fails.
  }
}

/** The error as it may leave: its name, the shape of its message, and where it was thrown. A message can hold what a member typed or what a service answered. */
function shape(err: unknown): Error {
  const { errorName, message } = errorFields(err);
  const error = new Error(messageTemplate(message));
  error.name = errorName;
  if (err instanceof Error && err.stack) error.stack = [`${errorName}: ${error.message}`, ...err.stack.split('\n').filter((l) => /^\s+at /.test(l))].join('\n');
  return error;
}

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
    Sentry.captureException(shape(err), {
      tags: { route, status: String(status) },
      ...(extra ? { extra } : {}),
    });
    routeReportHook()?.reported(err);
  } catch {
    // Reporting must never be the reason the route fails.
  }
}
