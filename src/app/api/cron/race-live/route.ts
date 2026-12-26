import { NextRequest, NextResponse } from 'next/server';
import { raceLiveTick } from '@/lib/race-live/server';
import { vercelCronGate } from '@/lib/race-live/vercel-cron-gate';
import { cronPaused } from '@/lib/cron-pause';
import { internalErrorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { isAuthorizedCron } from '@/lib/cron/auth';
import { monitorCron } from '@/lib/sentry/cron';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Race-day poller. Cheap when nothing is active: one select. Gated by CRON_SECRET like every cron.
//
// GET  = the Vercel cron (vercel.json, every minute; Vercel always calls crons with GET and
//        `Authorization: Bearer $CRON_SECRET`). A no-op `{skipped}` unless the `race_live_vercel_cron`
//        feature is on AND a race window is open (lib/race-live/vercel-cron-gate.ts). A tick that
//        reports errors answers 500 so the failure shows in Vercel's cron log.
// POST = a manual / GitHub Actions call (.github/workflows/race-live.yml, dispatch only). Ungated,
//        exactly as before R12, so turning the Vercel cron on or off never changes the manual path.
async function run(request: NextRequest) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
  }
  try {
    if (request.method === 'GET') {
      const gate = await vercelCronGate(createServerClient(), Date.now());
      if (!gate.open) return NextResponse.json({ skipped: gate.skipped });
      const out = await raceLiveTick();
      if (out.errors.length) return NextResponse.json({ ...out, error: 'race-live tick reported errors', code: 'race_live_tick_errors' }, { status: 500 });
      return NextResponse.json(out);
    }
    return NextResponse.json(await raceLiveTick());
  } catch (error) {
    console.error('race-live tick failed', error);
    return NextResponse.json(internalErrorBody('tick failed'), { status: 500 });
  }
}
// monitorCron makes each tick one outbound-gateway run (LiveTrack reads counted, one summary line
// at the end) and one Sentry Crons check-in.
const monitored = monitorCron('/api/cron/race-live', (request) => run(request as NextRequest));
export const POST = monitored;
export const GET = monitored;
