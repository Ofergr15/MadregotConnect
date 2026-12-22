import { monitorCron } from '@/lib/sentry/cron';
import { NextResponse, after } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { runDetectors } from '@/lib/bugs/run';
import { cronPaused } from '@/lib/cron-pause';
import { sweepSilentEndpoints } from '@/lib/push-ghosts';
import { runSchemaCheck } from '@/lib/supabase/live-schema';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * The nightly detector pass — see `lib/bugs/detectors.ts` for what it looks for
 * and, more importantly, for the four rules that keep it from becoming noise.
 *
 * Runs at 03:12 rather than on the hour: the 5-minute sync cron and the badge
 * sweep already own the round numbers, and a detector reading half-written data
 * would spend its first week reporting the other crons' intermediate states.
 *
 * Secured with CRON_SECRET like every other cron. The one write outside the board is the
 * dead push endpoint sweep (R22 G1). Nothing here writes to an
 * athlete-visible surface and nothing is sent to anybody — the whole output is
 * rows on the coach's own reports board.
 */
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = request.headers.get('authorization');
    if (auth !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  const supabase = createServerClient();
  try {
    // R22 G1: drop the endpoints that take pushes and show none BEFORE the detectors read the
    // table, so push_orphan reports what is still open, not what was already cleaned
    // (lib/push-ghosts sweepSilentEndpoints). Best effort: a failed sweep never stops the pass.
    let pushSweep: Awaited<ReturnType<typeof sweepSilentEndpoints>> | { error: string };
    try { pushSweep = await sweepSilentEndpoints(supabase); } catch (e) { pushSweep = { error: e instanceof Error ? e.message : 'sweep-failed' }; }
    const result = await runDetectors(supabase);
    // The daily schema check (lib/supabase/live-schema.ts): which migrations main expects that
    // production doesn't have, and whether the public key can read any rows. After the reply,
    // on its own budget, so the detector pass never waits on it; its result goes to the log,
    // Sentry and app_settings `schema_check_last`.
    try {
      after(async () => {
        try { await runSchemaCheck(supabase); } catch (e) { console.error('[schema-check] failed', e); }
      });
    } catch { /* outside a request scope (a test or a script): nothing to schedule after */ }
    return NextResponse.json({
      ok: true,
      // Summarised, not dumped: the findings themselves are on the board, and a
      // cron log full of Hebrew evidence prose is not where anybody reads them.
      findings: result.findings.length,
      opened: result.opened,
      refreshed: result.refreshed,
      weak: result.findings.filter(f => f.strength === 'weak').length,
      detectors: result.findings.map(f => f.detector),
      skipped: result.skipped,
      // Which detectors could not run at all — migration 118 unapplied means the
      // five that read the browser have not been checked, and that is a different
      // statement from having checked them and found nothing.
      notChecked: result.notChecked,
      // Says so out loud rather than reporting a cheerful zero: until migration
      // 117 is applied there is nowhere to file a finding, so a pass that found
      // three things and stored none must not look like a quiet night.
      storageMissing: result.storageMissing,
      pushSweep,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'detect-failed' },
      { status: 500 },
    );
  }
}

export const GET = monitorCron('/api/cron/detect', run);
export const POST = monitorCron('/api/cron/detect', run);
