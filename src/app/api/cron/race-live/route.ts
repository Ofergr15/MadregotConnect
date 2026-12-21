import { NextRequest, NextResponse } from 'next/server';
import { raceLiveTick } from '@/lib/race-live/server';
import { vercelCronGate } from '@/lib/race-live/vercel-cron-gate';
import { cronPaused } from '@/lib/cron-pause';
import { internalErrorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { resultsFeedTick } from '@/lib/race-live/results-feed';
import { withOutboundRun } from '@/lib/outbound/gateway';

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
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
  }
  try {
    // Post-race results cards (task 243): every 10th minute between the freeze and the purge;
    // a dry run (log only) unless RACE_RESULTS_FEED=on.
    const withResults = async (tick: Awaited<ReturnType<typeof raceLiveTick>>) => {
      const results = await resultsFeedTick(createServerClient());
      return { ...tick, resultsFeed: results.map(({ eventId, dryRun, created, updated, unchanged, failed }) => ({ eventId, dryRun, created, updated, unchanged, failed })) };
    };
    if (request.method === 'GET') {
      const gate = await vercelCronGate(createServerClient(), Date.now());
      if (!gate.open) return NextResponse.json({ skipped: gate.skipped });
      const out = await withResults(await raceLiveTick());
      if (out.errors.length) return NextResponse.json({ ...out, error: 'race-live tick reported errors', code: 'race_live_tick_errors' }, { status: 500 });
      return NextResponse.json(out);
    }
    return NextResponse.json(await withResults(await raceLiveTick()));
  } catch (error) {
    console.error('race-live tick failed', error);
    return NextResponse.json(internalErrorBody('tick failed'), { status: 500 });
  }
}
// One outbound-gateway run per tick: LiveTrack (Garmin) reads counted, one summary line at the end.
const counted = (request: NextRequest) => withOutboundRun('cron-race-live', () => run(request));
export const POST = counted;
export const GET = counted;
