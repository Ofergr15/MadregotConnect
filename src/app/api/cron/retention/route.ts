import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { monitorCron } from '@/lib/sentry/cron';
import { sweepDeletedLeftovers } from '@/lib/account/leftovers';
import { runRetention, retentionModeFromEnv, type RetentionDb } from '@/lib/retention/run';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET|POST /api/cron/retention — daily data-retention pass (task 168, docs/data-retention.md).
// DRY RUN unless the env var RETENTION_PURGE is exactly "on": it counts what each rule would
// delete and logs one line, deleting nothing. Gated by CRON_SECRET, fail-closed like race-live.
//
// The second pass, copies of a deleted member's name, email and phone (lib/account/leftovers), has its own
// switch, DELETED_LEFTOVERS_PURGE=on, for the same reason: until then it only counts.
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request, { requireSecret: true });
  if (denied) return denied;
  const db = createServerClient();
  const report = await runRetention(db as unknown as RetentionDb, { mode: retentionModeFromEnv(process.env) });
  console.log(`[retention] ${report.mode}: ${report.rules.map((r) => `${r.id}=${r.rows ?? `err(${r.error})`}`).join(' ')}`);
  const leftovers = await sweepDeletedLeftovers(db, { write: process.env.DELETED_LEFTOVERS_PURGE === 'on' });
  console.log(`[retention] deleted-member copies ${leftovers.mode}: accounts=${leftovers.accounts} skipped=${leftovers.skipped} rows=${leftovers.found} failed=${leftovers.failed.length}`);
  return NextResponse.json({ ...report, leftovers });
}
export const POST = monitorCron('/api/cron/retention', run);
export const GET = monitorCron('/api/cron/retention', run);
