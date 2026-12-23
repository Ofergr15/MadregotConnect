import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { monitorCron } from '@/lib/sentry/cron';
import { dryRunDueComposerItems } from '@/lib/scheduled-composer/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// The composer's DRY-RUN sender (task 153, lib/scheduled-composer/server.ts): records what each
// due scheduled message / poll would have sent, and moves it to its next time. Never sends.
// Not in vercel.json yet (owner question in docs/night-questions.md). Gated by CRON_SECRET like every cron.
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request, { requireSecret: true });
  if (denied) return denied;
  try {
    return NextResponse.json(await dryRunDueComposerItems(createServerClient()));
  } catch (error) {
    console.error('scheduled-composer dry run failed', error);
    return NextResponse.json({ error: 'dry run failed', code: 'internal' }, { status: 500 });
  }
}
// Not in vercel.json, so no Sentry check-in: monitorCron only adds the outside-call summary line.
export const POST = monitorCron('/api/cron/scheduled-composer', run);
export const GET = monitorCron('/api/cron/scheduled-composer', run);
