import * as Sentry from '@sentry/nextjs';

/**
 * Next.js server start hook: Sentry, plus error grouping (task 261,
 * lib/observability/error-groups-install.ts) on the Node runtime. An error a route
 * did not catch is already printed by Next through console.error, so grouping counts
 * it there; onRequestError below is Sentry's only.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('../sentry.server.config');
    const m = await import('./lib/observability/error-groups-install');
    if (m.errorGroupingEnabled()) m.installErrorGrouping();
  }
  if (process.env.NEXT_RUNTIME === 'edge') await import('../sentry.edge.config');
}

export const onRequestError = Sentry.captureRequestError;
