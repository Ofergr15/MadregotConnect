import type { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { fastest, type ApprovalStatus, type ApprovalTable, type Candidate, type Decision } from './rule';

/**
 * The database half of "a result that would enter a top 10 waits for an admin" (switch `club_result_approval`, off).
 * Tables: `result_approvals` + `result_approval_events` (migration 468, a draft: not run). Server only.
 *
 * FAILED READS ARE NOT "OFF". Off publishes everything, so a switch or a decision that could not be read is `unknown`:
 * the caller keeps what it last showed and writes nothing. A missing table is off, like a switch nobody turned on.
 */

type Db = ReturnType<typeof createServerClient>;
export type ApprovalMode = 'on' | 'off' | 'unknown';

export const APPROVALS = 'result_approvals';
export const APPROVAL_EVENTS = 'result_approval_events';

/** `alreadyOn`: what is shown now was made with approvals. Then a missing table is a fault, not a club that never set it up. */
export async function approvalMode(db: Db, alreadyOn = false): Promise<ApprovalMode> {
  const { rows, failed } = await readClubEnablementRows(['club_result_approval'], db);
  if (failed) return 'unknown';
  if (!resolveClubScope('club_result_approval', rows ?? [])) return 'off';
  try {
    const { error } = await db.from(APPROVALS).select('id').limit(1);
    if (!error) return 'on';
    return isMissingTable(error) && !alreadyOn ? 'off' : 'unknown';
  } catch {
    return 'unknown';
  }
}

interface Row {
  id: string; version: number; table_key: ApprovalTable; bucket_key: string; athlete_id: string | null; runner_name: string | null;
  result_key: string; activity_id: string | null; start_at: string | null; distance_m: number | string | null; duration_s: number | string | null;
  seconds: number; from_segment: boolean; status: ApprovalStatus; origin: 'new' | 'baseline';
  waiting_since: string; decided_at: string | null; decided_by: string | null;
}
export const DECISION_COLS = 'id, version, table_key, bucket_key, athlete_id, runner_name, result_key, activity_id, start_at, distance_m, duration_s, seconds, from_segment, status, origin, waiting_since, decided_at, decided_by';
const num = (v: number | string | null) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export function toDecision(raw: unknown): Decision {
  const r = raw as Row;
  return {
    id: r.id, version: r.version, table: r.table_key, bucket: r.bucket_key, athleteId: r.athlete_id, runnerName: r.runner_name,
    resultKey: r.result_key, activityId: r.activity_id, startAt: r.start_at, distanceM: num(r.distance_m), durationSec: num(r.duration_s),
    seconds: Number(r.seconds), fromSegment: !!r.from_segment, status: r.status, origin: r.origin,
    waitingSince: r.waiting_since, decidedAt: r.decided_at, decidedBy: r.decided_by,
  };
}

/** Every decision of one table, or one runner's. Throws when it could not be read. */
export async function readDecisions(db: Db, table: ApprovalTable, athleteId?: string): Promise<Decision[]> {
  const rows = await fetchAllRows<Row>((from, to) => {
    const q = db.from(APPROVALS).select(DECISION_COLS).eq('table_key', table);
    return (athleteId ? q.eq('athlete_id', athleteId) : q).order('id').range(from, to) as never;
  });
  return rows.map(toDecision);
}

export interface Ask {
  table: ApprovalTable;
  bucket: string;
  athleteId: string | null;
  runnerName?: string | null;
  candidate: Candidate;
  /** The row this result already has, when it has one. */
  decision: Decision | null;
}

const asRow = (a: Omit<Ask, 'decision'>) => ({
  table_key: a.table, bucket_key: a.bucket, athlete_id: a.athleteId, runner_name: a.athleteId ? null : a.runnerName ?? null,
  result_key: a.candidate.resultKey, activity_id: a.candidate.activityId, start_at: a.candidate.startAt,
  distance_m: a.candidate.distanceM, duration_s: a.candidate.durationSec,
  seconds: Math.round(fastest(a.candidate)), from_segment: a.candidate.fromSegment,
});
const UNIQUE = 'table_key,bucket_key,result_key';

/** What was in the tables when the switch went on counts as approved. A result that has a row keeps it. Throws when it was not written. */
export async function writeBaseline(db: Db, list: Array<Omit<Ask, 'decision'>>, now = new Date()): Promise<void> {
  const at = now.toISOString();
  for (let i = 0; i < list.length; i += 200) {
    const { error } = await db.from(APPROVALS).upsert(
      list.slice(i, i + 200).map((a) => ({ ...asRow(a), status: 'approved', origin: 'baseline', waiting_since: at, decided_at: at })),
      { onConflict: UNIQUE, ignoreDuplicates: true },
    );
    if (error) throw error;
  }
}

async function log(db: Db, rows: Array<{ approval_id: string; action: string; seconds: number }>): Promise<void> {
  if (!rows.length) return;
  const { error } = await db.from(APPROVAL_EVENTS).insert(rows);
  if (error) console.error('[result-approval] log not written', (error as { code?: string }).code ?? '');
}

/**
 * The rows an admin is asked about. Returns those that wait since now. Throws when a row was not written: nothing was published,
 * the result is only not asked about yet, and the next computation asks again.
 */
export async function writeAsks(db: Db, asks: Ask[], now = new Date()): Promise<Decision[]> {
  const at = now.toISOString();
  const fresh: Decision[] = [];
  const events: Array<{ approval_id: string; action: string; seconds: number }> = [];
  const add = asks.filter((a) => !a.decision);
  if (add.length) {
    const { data, error } = await db.from(APPROVALS).upsert(add.map((a) => ({ ...asRow(a), status: 'waiting', waiting_since: at })), { onConflict: UNIQUE, ignoreDuplicates: true }).select(DECISION_COLS);
    if (error) throw error;
    for (const d of (data ?? []).map(toDecision)) { fresh.push(d); events.push({ approval_id: d.id, action: 'waiting', seconds: d.seconds }); }
  }
  for (const a of asks) {
    const d = a.decision;
    if (!d) continue;
    const { result_key: _key, ...now_ } = asRow(a);
    void _key; // the row keeps the key it was first asked under
    const moved = d.seconds !== now_.seconds;
    if (d.status === 'waiting' && !moved && d.activityId === now_.activity_id) continue;
    // From approved: `decided_at` stays, so the list can say that this one was approved at another time.
    const patch = { ...now_, version: d.version + 1, updated_at: at, ...(d.status === 'waiting' ? {} : { status: 'waiting', waiting_since: at, told_at: null, reminded_at: null }) };
    const { data, error } = await db.from(APPROVALS).update(patch).eq('id', d.id).eq('version', d.version).select(DECISION_COLS);
    if (error) throw error;
    const row = (data ?? [])[0];
    if (!row) continue; // an admin or another server was quicker
    if (d.status !== 'waiting') fresh.push(toDecision(row));
    events.push({ approval_id: d.id, action: d.status === 'withdrawn' ? 'waiting' : 'changed', seconds: now_.seconds });
  }
  await log(db, events);
  return fresh;
}

/** Rows that wait for nothing any more: the run is gone, or ten faster results were approved meanwhile. Kept, not deleted. */
export async function withdraw(db: Db, gone: Decision[], now = new Date()): Promise<void> {
  const done: Decision[] = [];
  for (const d of gone) {
    const { data, error } = await db.from(APPROVALS).update({ status: 'withdrawn', version: d.version + 1, updated_at: now.toISOString() })
      .eq('id', d.id).eq('version', d.version).eq('status', 'waiting').select('id');
    if (error) throw error;
    if (data?.length) done.push(d);
  }
  await log(db, done.map((d) => ({ approval_id: d.id, action: 'withdrawn', seconds: d.seconds })));
}

/** Of these runs, the ones marked "רק אני". Throws when that is not known: nobody is asked about a run that may be private. */
export async function privateRuns(db: Db, activityIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < activityIds.length; i += 100) {
    const { data, error } = await db.from('feed_items').select('activity_id').in('activity_id', activityIds.slice(i, i + 100)).eq('visibility', 'private');
    if (error) throw error;
    for (const r of (data ?? []) as Array<{ activity_id: string }>) out.add(String(r.activity_id));
  }
  return out;
}
