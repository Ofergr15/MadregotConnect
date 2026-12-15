import * as Sentry from '@sentry/nextjs';

/**
 * A route that catches its own error and answers 500 never reaches Sentry —
 * `onRequestError` only sees what was thrown out of the handler. So the catch
 * blocks of the screens a push opens call this before answering (2026-12-15:
 * the entry queue failed its first load and nothing was reported).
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
  } catch {
    // Reporting must never be the reason the route fails.
  }
}
