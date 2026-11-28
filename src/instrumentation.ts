/**
 * Next.js server start hook. Only job today: error grouping (task 261,
 * lib/observability/error-groups-install.ts), Node runtime only. An error a route
 * did not catch is already printed by Next through console.error, so it is counted
 * there — no onRequestError hook, which would count it twice.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const m = await import('./lib/observability/error-groups-install');
  if (m.errorGroupingEnabled()) m.installErrorGrouping();
}
