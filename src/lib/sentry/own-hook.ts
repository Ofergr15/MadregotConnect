import * as Sentry from '@sentry/nextjs';

/**
 * The Sentry alert hook (app/api/sentry/alert-hook) must never report to Sentry itself.
 *
 * Sentry calls it for every alert. An event raised while it runs (a database read that failed, a push
 * read cut at its cap, a throw) is a new issue, so a new alert, so another call: one bad minute fed
 * itself. Everything raised under the mark below is dropped before it is sent. What went wrong is still
 * one line in the server log.
 */
const MARK = 'own_alert_hook';
const PATH = 'sentry/alert-hook';

/** Run the hook with every Sentry event it raises marked as its own. */
export function asOwnHook<T>(run: () => Promise<T>): Promise<T> {
  return Sentry.withIsolationScope((scope) => {
    scope.setTag(MARK, '1');
    return run();
  });
}

/** True inside `asOwnHook`: a report made here goes nowhere, so it must not use up anybody else's turn. */
export function inOwnHook(): boolean {
  try {
    return Sentry.getIsolationScope().getScopeData().tags[MARK] === '1';
  } catch {
    return false;
  }
}

/** Is this event the hook's own? By the mark, or by its address when it was raised outside the handler. */
export function isOwnHookEvent(event: { tags?: Record<string, unknown>; transaction?: string }): boolean {
  return event.tags?.[MARK] === '1' || event.tags?.route === PATH || !!event.transaction?.includes(`/api/${PATH}`);
}
