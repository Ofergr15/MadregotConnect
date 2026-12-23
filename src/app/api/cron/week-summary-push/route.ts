import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { monitorCron } from '@/lib/sentry/cron';
import { internalErrorBody } from '@/lib/api-error';
import { summaryPushWindow } from '@/lib/weekly-summary/summary-push';
import { dryRunWeekSummaryPush } from '@/lib/weekly-summary/summary-push-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/week-summary-push[?at=<ISO instant>] — the Sunday 19:00 weekly summary
 * push (task 303), DRY RUN ONLY: it answers with who would get the push and what it would
 * say (lib/weekly-summary/summary-push*.ts) and sends nothing, writes nothing.
 *
 * Schedule-aware: safe to ping every hour; outside Sunday 19:00–19:59 Israel time
 * (DST-safe) it answers `{ due: false }` without touching the database. `at` replays a
 * given instant (e.g. `2026-11-29T17:05:00Z`) to check a week by hand.
 *
 * NOT scheduled anywhere (no vercel.json cron, no workflow): see docs/night-questions/r11-303.md.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`; fails CLOSED when CRON_SECRET is unset —
 * the answer lists member ids and their weekly numbers.
 */
// Not in vercel.json, so no Sentry check-in: monitorCron only adds the outside-call summary line.
export const GET = monitorCron('/api/cron/week-summary-push', run);

async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request, { requireSecret: true });
  if (denied) return denied;
  const atRaw = new URL(request.url).searchParams.get('at');
  const now = atRaw ? new Date(atRaw) : new Date();
  if (Number.isNaN(now.getTime())) return NextResponse.json({ error: 'at must be an ISO instant', code: 'invalid_at' }, { status: 400 });
  const window = summaryPushWindow(now);
  if (!window) return NextResponse.json({ dryRun: true, due: false, at: now.toISOString() });
  try {
    const report = await dryRunWeekSummaryPush(createServerClient(), window, now);
    return NextResponse.json({ ...report, due: true, at: now.toISOString() });
  } catch (err) {
    console.error('GET /api/cron/week-summary-push error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
