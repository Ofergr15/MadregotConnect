import * as Sentry from '@sentry/nextjs';
import vercel from '../../../vercel.json';
import { withOutboundRun } from '@/lib/outbound/gateway';

/**
 * Sentry Crons for /api/cron/*: one check-in per authorised run, schedule read
 * from vercel.json so the two can't drift. A 401/403 (wrong or missing secret)
 * records nothing; a 5xx or a throw marks the run failed. Crons with no
 * schedule in vercel.json (race-live) pass straight through.
 */
type Handler = (req: Request) => Promise<Response> | Response;

const SCHEDULES: Record<string, string> = Object.fromEntries(
  (vercel.crons ?? []).map((c: { path: string; schedule: string }) => [c.path, c.schedule]),
);

export function monitorCron(path: string, inner: Handler): (req: Request) => Promise<Response> {
  const schedule = SCHEDULES[path];
  const slug = path.replace(/^\/api\//, '').replace(/\//g, '-');
  // Every cron run is one outbound-gateway run: Garmin/Strava calls counted, one summary line at
  // the end (lib/outbound/gateway.ts). cron/sync logs it even when no call was made.
  const handler = (req: Request) => withOutboundRun(slug, () => inner(req), { always: path === '/api/cron/sync' });
  return async (req: Request) => {
    if (!schedule) return handler(req);
    const started = Date.now();
    // One check-in after the run (no in_progress), so an unauthorised hit that
    // never ran leaves nothing open to time out.
    const report = (status: 'ok' | 'error') =>
      Sentry.captureCheckIn(
        { monitorSlug: slug, status, duration: (Date.now() - started) / 1000 },
        { schedule: { type: 'crontab', value: schedule }, checkinMargin: 5, maxRuntime: 6, timezone: 'UTC' },
      );
    try {
      const res = await handler(req);
      if (res.status !== 401 && res.status !== 403) report(res.status >= 500 ? 'error' : 'ok');
      return res;
    } catch (e) {
      report('error');
      throw e;
    }
  };
}
