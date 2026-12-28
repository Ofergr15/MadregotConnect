import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { apiError } from '@/lib/api-error';
import { cronPaused } from '@/lib/cron-pause';
import { sweepDeletedLeftovers } from '@/lib/account/leftovers';
import { eraseJoinAnswers } from '@/lib/join-flow/erase';
import { purgeEveningMap } from '@/lib/evening-map/store';
import { runRetention, retentionModeFromEnv, type RetentionDb } from '@/lib/retention/run';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET|POST /api/cron/retention — daily data-retention pass (task 168, docs/data-retention.md).
// DRY RUN unless the env var RETENTION_PURGE is exactly "on": it counts what each rule would
// delete and logs one line, deleting nothing. Gated by CRON_SECRET, fail-closed like race-live.
//
// The second pass, copies of a deleted member's name, email and phone (lib/account/leftovers), has its own
// switch, DELETED_LEFTOVERS_PURGE=on, for the same reason: until then it only counts.
async function run(request: NextRequest) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return apiError(401, 'Unauthorized');
  }
  const db = createServerClient();
  const report = await runRetention(db as unknown as RetentionDb, { mode: retentionModeFromEnv(process.env) });
  console.log(`[retention] ${report.mode}: ${report.rules.map((r) => `${r.id}=${r.rows ?? `err(${r.error})`}${r.waits ? '(counted)' : ''}`).join(' ')}`);
  const leftovers = await sweepDeletedLeftovers(db, { write: process.env.DELETED_LEFTOVERS_PURGE === 'on' });
  console.log(`[retention] deleted-member copies ${leftovers.mode}: accounts=${leftovers.accounts} skipped=${leftovers.skipped} rows=${leftovers.found} failed=${leftovers.failed.length}`);
  // Always writes: what it takes out was collected under this promise (docs/data-retention.md).
  const joiners = await eraseJoinAnswers(db);
  console.log(`[retention] sign-up birth dates: erased=${joiners.erased} failed=${joiners.failed.length}`);
  // Always deletes, by the same rule: where people ran is kept for one evening (docs/data-retention.md).
  const evening = await purgeEveningMap(db);
  if (evening.failed.length) console.error(`[retention] evening map: failed=${evening.failed.join(' ')}`);
  return NextResponse.json({ ...report, leftovers, joiners });
}
export const POST = run;
export const GET = run;
