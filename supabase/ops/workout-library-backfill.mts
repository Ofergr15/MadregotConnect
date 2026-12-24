// One-off: fill workout_library (T122, migration 406) from the weeks saved into weekly_plans
// before the live path existed. NOT a migration, no DDL. Do not run on prod until Ofer approves.
//
//   Dry run (default, reads only, prints counts + a sample):
//     npx --yes tsx ./supabase/ops/workout-library-backfill.mts
//   Write:
//     npx --yes tsx ./supabase/ops/workout-library-backfill.mts --apply
//   Options: --read-batch=500 --write-batch=200 --sample=10
//
// Credentials: NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY from the environment
// (or .env.local, like scripts/*.mts). The key is never printed; only the URL's host is.
//
// Rows are built by libraryRowsFromPlan (src/lib/workouts/library.ts), the function every live
// save calls, and deduped on the same unique `fingerprint`. Existing fingerprints are skipped
// (insert ... on conflict do nothing), so a second run inserts 0.
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { WORKOUT_LIBRARY_TABLE } from '@/lib/workouts/library';
import {
  chunk, collectBackfillRows, parseBackfillArgs, partitionNew, perPack, sampleLine,
  type BackfillPlan, type BackfillRow,
} from '@/lib/workouts/library-backfill';
import { isMissingTable } from '@/lib/supabase/schema-drift';

const args = parseBackfillArgs(process.argv.slice(2));
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.');
  process.exit(2);
}
const sb = createClient(url, key, { auth: { persistSession: false } });
console.log(`target: ${new URL(url).host} | mode: ${args.apply ? 'APPLY (writes)' : 'dry run (no writes)'}`);

// 1. The table must exist (migration 406).
{
  const { error } = await sb.from(WORKOUT_LIBRARY_TABLE).select('fingerprint', { head: true, count: 'exact' });
  if (error) {
    console.error(isMissingTable(error) ? 'workout_library does not exist: apply migration 406 first.' : `workout_library read failed: ${error.message}`);
    process.exit(1);
  }
}

// 2. Every week, keyset-paged by id. Rows are merged per fingerprint as they come.
const merged = new Map<string, BackfillRow>();
let plansScanned = 0;
let workoutsFound = 0;
let after: string | null = null;
for (;;) {
  let q = sb.from('weekly_plans').select('id, parsed_workouts, created_at, athlete_id').order('id', { ascending: true }).limit(args.readBatch);
  if (after) q = q.gt('id', after);
  const { data, error } = await q;
  if (error) throw new Error(`weekly_plans read failed: ${error.message}`);
  const page = (data ?? []) as BackfillPlan[];
  if (page.length === 0) break;
  const c = collectBackfillRows(page, merged);
  plansScanned += c.plansScanned;
  workoutsFound += c.workoutsFound;
  after = String(page[page.length - 1].id);
  if (page.length < args.readBatch) break;
}
const rows = [...merged.values()];

// 3. Which fingerprints the table already has (written by the live path or a previous run).
const existing = new Set<string>();
for (const part of chunk(rows.map((r) => r.fingerprint), 100)) {
  const { data, error } = await sb.from(WORKOUT_LIBRARY_TABLE).select('fingerprint').in('fingerprint', part);
  if (error) throw new Error(`workout_library read failed: ${error.message}`);
  for (const r of data ?? []) existing.add(String((r as { fingerprint: string }).fingerprint));
}
const { toInsert, present } = partitionNew(rows, existing);

console.log(`\nweekly_plans scanned:      ${plansScanned}`);
console.log(`workouts found:            ${workoutsFound} (before dedupe)`);
console.log(`distinct (pack, workout):  ${rows.length}`);
console.log(`would insert:              ${toInsert.length}`);
console.log(`already present (skipped): ${present.length}`);
console.log('\nper pack:');
for (const p of perPack(toInsert, present)) console.log(`  ${p.pack.padEnd(20)} insert ${String(p.insert).padStart(6)}   present ${String(p.present).padStart(6)}`);
if (args.sample > 0 && toInsert.length > 0) {
  console.log(`\nsample of ${Math.min(args.sample, toInsert.length)} rows to insert:`);
  for (const r of toInsert.slice(0, args.sample)) console.log(`  ${sampleLine(r)}`);
}

if (!args.apply) {
  console.log('\ndry run: nothing written. Re-run with --apply to insert.');
  process.exit(0);
}

// 4. Insert in batches. ignoreDuplicates = ON CONFLICT (fingerprint) DO NOTHING: a row written
//    by the live path between step 3 and now is left untouched.
let inserted = 0;
let batchNo = 0;
for (const batch of chunk(toInsert, args.writeBatch)) {
  batchNo += 1;
  const { data, error } = await sb.from(WORKOUT_LIBRARY_TABLE)
    .upsert(batch, { onConflict: 'fingerprint', ignoreDuplicates: true })
    .select('fingerprint');
  if (error) {
    console.error(`batch ${batchNo} failed after ${inserted} inserted: ${error.message}. Re-run to continue; done rows are skipped.`);
    process.exit(1);
  }
  inserted += (data ?? []).length;
  console.log(`  batch ${batchNo}: +${(data ?? []).length}`);
}
console.log(`\ninserted ${inserted} of ${toInsert.length}`);
