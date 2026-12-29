import { NextResponse } from 'next/server';
import { errorCode } from '@/lib/errors/swallowed';
import { monitorCron } from '@/lib/sentry/cron';
import { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { deadlineFrom } from '@/lib/cron/budget';
import { readWestNights } from '@/lib/wellness/west-nights';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Last night's sleep for members west of Israel, on the day it ended (lib/wellness/west-nights.ts).
 *
 * 16:40 UTC: 11:40 in New York, 08:40 in Los Angeles, and still the same date in Israel in summer and in winter.
 * Behind `wellness_west_nights` (off): off = no read and no Garmin call.
 */
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const outOfTime = deadlineFrom();
  const denied = cronAuthDenied(request);
  if (denied) return denied;
  try {
    const supabase = createServerClient();
    if (!(await clubSwitchOn('wellness_west_nights', supabase))) return NextResponse.json({ ok: true, skipped: 'switch_off' });
    const result = await readWestNights(supabase, undefined, { outOfTime });
    console.log('[wellness-west]', JSON.stringify(result));
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error('Wellness west error:', errorCode(error));
    return NextResponse.json({ error: 'wellness-west-failed', code: 'failed' }, { status: 500 });
  }
}

export const GET = monitorCron('/api/cron/wellness-west', run);
export const POST = monitorCron('/api/cron/wellness-west', run);
