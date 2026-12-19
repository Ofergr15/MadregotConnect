/**
 * The staff pain-triage list (F-11, TP #7): every open or withdrawn pain report of a runner
 * the caller sees AS STAFF, with its triage state (./pain-triage.ts).
 *
 * WHO is exactly the existing staff list's rule (GET /api/pain-reports?staff=1):
 * `runnersCallerSeesAsStaff` → `staffMaySeePain` — admin / super user everyone, a club coach
 * the club runners, an academy runner only their own coaches and the academy managers.
 * Nothing here widens it. The caller's own reports are never in it (owner, not staff).
 *
 * The reads, in order, each scoped before it is made:
 *   1. which runners have an open/withdrawn report (ids only, every page);
 *   2. which of them the caller sees (one batched read, the shared gate);
 *   3. ONLY those runners' reports, their names, and their threads' timestamps and sides
 *      plus check-in trends — never a message body (the list shows none; the detail route
 *      does, and stamps seen_at there). This read stamps nothing.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { PAIN_SELECT, runnersCallerSeesAsStaff, shapePain, type PainRow } from './pain-server';
import { sortTriage, triageCounts, triageOf, type Triage, type TriageState } from './pain-triage';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const TRIAGE_STATUSES = ['open', 'withdrawn'];

export type TriageItem = ReturnType<typeof shapePain> & {
  athleteName: string | null;
  avatarUrl: string | null;
  triage: Triage;
};

export interface TriagePayload {
  items: TriageItem[];
  counts: Record<TriageState, number> & { needsReply: number };
  migrationPending?: true;
}

const EMPTY_COUNTS = (): TriagePayload['counts'] => ({ new: 0, runner_waiting: 0, seen: 0, answered: 0, withdrawn: 0, needsReply: 0 });

/** Best effort on a table that may be missing; any other error throws. */
async function optional<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

export async function loadPainTriage(db: Db, caller: VerifiedCaller, now: Date = new Date()): Promise<TriagePayload> {
  let open: Array<{ id: string; athlete_id: string }>;
  try {
    open = await fetchAllRows<{ id: string; athlete_id: string }>((from, to) =>
      db.from('pain_reports').select('id, athlete_id').in('status', TRIAGE_STATUSES).order('id').range(from, to));
  } catch (err) {
    if (isMissingTable(err)) return { items: [], counts: EMPTY_COUNTS(), migrationPending: true };
    throw err;
  }
  const runners = [...new Set(open.map((r) => r.athlete_id))];
  const visible = await runnersCallerSeesAsStaff(db, caller, runners);
  if (!visible.size) return { items: [], counts: EMPTY_COUNTS() };
  const ids = [...visible];

  const [rows, names] = await Promise.all([
    fetchAllRows<PainRow>((from, to) => db.from('pain_reports').select(PAIN_SELECT)
      .in('status', TRIAGE_STATUSES).in('athlete_id', ids).order('created_at').order('id').range(from, to)),
    fetchAllRows<{ id: string; name: string | null; avatar_url: string | null }>((from, to) =>
      db.from('athletes').select('id, name, avatar_url').in('id', ids).order('id').range(from, to)),
  ]);
  // A report filed between the reads by a runner not checked above stays out (fail closed).
  const reports = rows.filter((r) => visible.has(r.athlete_id));
  if (!reports.length) return { items: [], counts: EMPTY_COUNTS() };
  const reportIds = reports.map((r) => r.id);

  const [messages, checkins] = await Promise.all([
    optional(() => fetchAllRows<{ report_id: string; from_staff: boolean; created_at: string }>((from, to) =>
      db.from('pain_report_messages').select('report_id, from_staff, created_at').in('report_id', reportIds).order('created_at').order('id').range(from, to))),
    optional(() => fetchAllRows<{ report_id: string; trend: string; severity: number | null; created_at: string }>((from, to) =>
      db.from('pain_checkins').select('report_id, trend, severity, created_at').in('report_id', reportIds).order('created_at').order('id').range(from, to))),
  ]);

  const nameOf = new Map(names.map((a) => [a.id, a]));
  const items: TriageItem[] = reports.map((r) => {
    const shaped = shapePain(r);
    const thread = messages.filter((m) => m.report_id === r.id);
    const triage = triageOf({
      status: r.status,
      createdAt: r.created_at,
      seenAt: r.seen_at,
      escalatedAt: r.escalated_at,
      severe: shaped.severe,
      staffMessageAts: thread.filter((m) => m.from_staff).map((m) => m.created_at),
      runnerMessageAts: thread.filter((m) => !m.from_staff).map((m) => m.created_at),
      checkins: checkins.filter((c) => c.report_id === r.id).map((c) => ({ trend: c.trend, severity: c.severity, createdAt: c.created_at })),
    }, now);
    const a = nameOf.get(r.athlete_id);
    return { ...shaped, athleteName: a?.name ?? null, avatarUrl: a?.avatar_url ?? null, triage };
  });
  const sorted = sortTriage(items);
  return { items: sorted, counts: triageCounts(sorted) };
}
