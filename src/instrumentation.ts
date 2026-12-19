import * as Sentry from '@sentry/nextjs';
import { routeTag } from './lib/sentry/report-route-error';
import { clientPlatform } from './lib/client-platform';

/**
 * Next.js server start hook: Sentry, plus error grouping (task 261,
 * lib/observability/error-groups-install.ts) on the Node runtime. An error a route
 * did not catch is already printed by Next through console.error, so grouping counts
 * it there; onRequestError below is Sentry's only. A 5xx a route answers itself is
 * reported by lib/sentry/capture-5xx.ts.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('../sentry.server.config');
    const m = await import('./lib/observability/error-groups-install');
    if (m.errorGroupingEnabled()) m.installErrorGrouping();
    const { installCapture5xx } = await import('./lib/sentry/capture-5xx');
    installCapture5xx();
    // Last, so it wraps the two above: a handled Garmin refresh refusal logs as a warning (native#322).
    const { installGarminLibraryLogLevel } = await import('./lib/garmin/library-log');
    installGarminLibraryLogLevel();
  }
  if (process.env.NEXT_RUNTIME === 'edge') await import('../sentry.edge.config');
}

/** An error thrown out of a handler, with the same `route`/`status` tags the caught ones get. */
export const onRequestError: typeof Sentry.captureRequestError = (error, request, context) =>
  Sentry.withScope((scope) => {
    if (context.routeType === 'route') scope.setTags({ route: routeTag(context.routePath), status: '500' });
    // Q-197: which client hit it (lib/client-platform.ts). A label for splitting the issue list, nothing more.
    try { scope.setTag('platform', clientPlatform(request)); } catch { /* never the reason a report is lost */ }
    Sentry.captureRequestError(error, request, context);
  });
