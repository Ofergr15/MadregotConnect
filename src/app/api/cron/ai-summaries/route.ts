import { NextResponse } from 'next/server';
import { monitorCron } from '@/lib/sentry/cron';
import { cronPaused } from '@/lib/cron-pause';
import { createServerClient } from '@/lib/supabase/server';
import { israelNow, israelToday } from '@/lib/utils';
import { cronDryRun } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';

// GET /api/cron/ai-summaries[?at=ISO]  (item 20, flag ai_week_summaries) — DRY RUN ONLY.
// Sunday 19:00–19:59 Israel (#395's slot) → the activity week closing tonight; the 1st of a month, same hour → the
// month that closed. Answers who WOULD get a draft; makes no model call and writes nothing. Not scheduled
// (nothing in vercel.json / .github/workflows). Bearer CRON_SECRET, fails closed when it is unset.
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 });
  }
  const at = new URL(request.url).searchParams.get('at');
  const now = at && !Number.isNaN(Date.parse(at)) ? new Date(at) : new Date();
  const { weekday, hour } = israelNow(now);
  try {
    return NextResponse.json(await cronDryRun(createServerClient(), { weekday, hour, day: israelToday(now) }));
  } catch (error) {
    console.error('[cron/ai-summaries] failed:', error);
    return NextResponse.json({ error: 'dry run failed', code: 'internal' }, { status: 500 });
  }
}

export const GET = monitorCron('/api/cron/ai-summaries', run);
