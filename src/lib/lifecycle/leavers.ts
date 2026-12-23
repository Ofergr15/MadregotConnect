import type { createServerClient } from '@/lib/supabase/server';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { RUN_TYPES } from '@/lib/club-numbers/compute';
import { errCode, isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { groupDisplayName, israelToday } from '@/lib/utils';
import type { LeaveScope } from './access';
import { ACQUISITION_SOURCES, loadAcquisition, type AcquisitionSource } from './acquisition';
import { inRange, type DateRange } from './range';
import { LEAVE_REASON_CODES, MIN_REASON_SPLIT, undoUntil, type CanReturn, type LeaveReasonCode } from './reasons';
import { EVENTS_TABLE, currentLeave, withEventCols, type LifecycleEventRow } from './server';
import { israelDateOf, tenureOf } from './tenure';

// ═════════════════════════════════════════════════════════════════════════════
// WHO LEFT AND WHY, AND WHERE MEMBERS CAME FROM: the two reads of the trends screen. The caller gates; `scope` narrows.
//
// Who counts, in both: somebody the club approved. Never an admin, a test account, or a deleted account (their name is
// gone). A leaver is a member who is out NOW: a cancelled leave and somebody who came back are not in the list.
// Somebody an admin took out (People, the entry queue) is one, with no reason recorded. Somebody taken out before they
// ever got in is a request that was closed, not a leaver.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;

interface MemberRow {
  id: string; name: string | null; email: string | null; role: string | null; status: string | null; approved: boolean | null;
  is_super_user: boolean | null; is_academy: boolean | null; group_id: string | null; created_at: string | null; approved_at: string | null;
  academy_joined_on: string | null; first_seen_at: string | null; last_seen_at: string | null; removed_at?: string | null; left_reason?: LeaveReasonCode | null;
}
const BASE = 'id, name, email, role, status, approved, is_super_user, is_academy, group_id, created_at, approved_at, academy_joined_on, first_seen_at, last_seen_at';


async function loadMembers(db: Db, scope: LeaveScope, onlyOut: boolean): Promise<{ rows: MemberRow[]; reasonColumn: boolean }> {
  const read = (cols: string) => fetchAllRows<MemberRow>((a, b) => {
    const q = db.from('athletes').select(cols).eq('approved', true);
    return (onlyOut ? q.eq('status', REMOVED_STATUS) : q).order('id').range(a, b).returns<MemberRow[]>();
  });
  let rows: MemberRow[]; let reasonColumn = true;
  try {
    rows = await read(`${BASE}, removed_at, left_reason`);
  } catch (err) {
    if (!isMissingColumn(err)) throw err;
    reasonColumn = false; // 458 not pasted
    rows = await read(`${BASE}, removed_at`);
  }
  const tests = await testAccountIds(db);
  return {
    reasonColumn,
    rows: rows.filter((r) => r.role !== 'admin' && !r.is_super_user && !tests.has(r.id) && !hasDeletedAddress(r) && (scope === 'club' || r.is_academy === true)),
  };
}

/** The whole history newest first, by athlete. Null = 458 is not there. */
async function loadHistory(db: Db): Promise<Map<string, LifecycleEventRow[]> | null> {
  let rows: LifecycleEventRow[];
  try {
    rows = await fetchAllRows<LifecycleEventRow>((a, b) =>
      withEventCols((cols) => db.from(EVENTS_TABLE).select(cols).order('at', { ascending: false }).order('id').range(a, b).returns<LifecycleEventRow[]>()));
  } catch (err) {
    if (isSchemaMissing(err)) return null;
    throw err;
  }
  const by = new Map<string, LifecycleEventRow[]>();
  for (const r of rows) { const l = by.get(r.athlete_id); if (l) l.push(r); else by.set(r.athlete_id, [r]); }
  return by;
}

export interface Leaver {
  id: string; name: string | null; academy: boolean; groupName: string | null;
  /** Israel date they left. */
  leftOn: string;
  recordedAt: string | null; recordedBy: string | null;
  /** Recorded on a later day than the leave itself. */
  backdated: boolean;
  reason: LeaveReasonCode | null;
  /** Nobody recorded a reason (as opposed to recording "unknown"). */
  reasonMissing: boolean;
  note: string | null;
  canReturn: CanReturn | null; returnAfter: string | null;
  tenureMonths: number | null;
  /** Until when the leave can be cancelled; null when it no longer can. */
  undoUntil: string | null;
  source: AcquisitionSource | null;
}

export interface LeaversAnswer {
  range: DateRange; scope: LeaveScope; total: number;
  /** False before migration 458: who left is known, why is not. */
  reasonsAvailable: boolean;
  /** Every reason with its count, plus `missing`. Null when not available or hidden. */
  reasons: { counts: Array<{ reason: LeaveReasonCode; n: number }>; missing: number } | null;
  reasonsHidden: 'small_group' | 'migration_pending' | null;
  medianTenureMonths: number | null;
  /** Out, with no known date: in no range, so counted apart. */
  undated: number;
  people: Leaver[];
}

/**
 * Taken out before they ever got in: approved, but still on the invitation and never seen in the app. Without a history
 * row nothing says what they were; then only a removal that also has no date reads as a closed request.
 */
function neverGotIn(m: MemberRow, takenOut: LifecycleEventRow | null): boolean {
  if (m.first_seen_at || m.last_seen_at) return false;
  const from = takenOut?.meta?.fromStatus;
  return typeof from === 'string' ? from === 'invited' : !m.removed_at;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

export async function loadLeavers(db: Db, scope: LeaveScope, range: DateRange, now: Date = new Date()): Promise<LeaversAnswer> {
  const [{ rows, reasonColumn }, history, sources] = await Promise.all([loadMembers(db, scope, true), loadHistory(db), loadAcquisition(db)]);
  const reasonsAvailable = reasonColumn && history !== null;

  const picked: Array<{ m: MemberRow; leftOn: string; leave: ReturnType<typeof currentLeave>; takenOut: LifecycleEventRow | null }> = [];
  let undated = 0;
  for (const m of rows) {
    const events = history?.get(m.id) ?? [];
    const leave = currentLeave(events, m.removed_at ?? null);
    const last = events.find((e) => e.kind !== 'paused' && e.kind !== 'injured');
    const takenOut = !leave && last?.kind === 'removed' ? last : null;
    if (!leave && neverGotIn(m, takenOut)) continue;
    // 458's own backfill dates a leave with no removed_at by the last visit: that is not a leave date.
    const dated = leave && !(leave.details.meta?.backfilled && !m.removed_at) ? leave.details.effective_on : null;
    const leftOn = dated ?? (m.removed_at ? israelDateOf(m.removed_at) : takenOut?.effective_on ?? null);
    if (!leftOn) { undated++; continue; }
    if (inRange(leftOn, range)) picked.push({ m, leftOn, leave, takenOut });
  }
  picked.sort((a, b) => (a.leftOn === b.leftOn ? a.m.id.localeCompare(b.m.id) : a.leftOn < b.leftOn ? 1 : -1));

  const names = await namesById(db, picked.map((p) => (p.leave?.details ?? p.takenOut)?.by_athlete_id));
  const groups = await groupNames(db, picked.map((p) => p.m.group_id));
  const people = picked.map(({ m, leftOn, leave, takenOut }): Leaver => {
    const d = leave?.details ?? null;
    // An admin took them out: nobody said why, whatever an older leave left on the row.
    const reason = takenOut ? null : m.left_reason ?? d?.reason ?? null;
    const recordedAt = leave?.left?.at ?? d?.at ?? takenOut?.at ?? null;
    // Undo needs 461, and so does `sources`.
    const until = sources && leave?.left && !leave.left.meta?.backfilled ? undoUntil(leave.left.at) : null;
    return {
      id: m.id, name: m.name, academy: !!m.is_academy, groupName: m.group_id ? groups.get(m.group_id) ?? null : null,
      leftOn, recordedAt: d?.meta?.backfilled ? null : recordedAt, recordedBy: names.get((d ?? takenOut)?.by_athlete_id ?? '') ?? null,
      backdated: !!recordedAt && !d?.meta?.backfilled && israelDateOf(recordedAt) > leftOn,
      reason, reasonMissing: !reason || (reason === 'unknown' && (!d || !!d.meta?.backfilled || !!d.meta?.noReason)),
      note: d?.note ?? null, canReturn: d?.can_return ?? null, returnAfter: d?.return_after ?? null,
      tenureMonths: tenureOf({ createdAt: m.created_at, approvedAt: m.approved_at, isAcademy: m.is_academy, academyJoinedOn: m.academy_joined_on, removedAt: leftOn }, now)?.months ?? null,
      undoUntil: until && new Date(until) > now ? until : null,
      source: sources?.get(m.id)?.source ?? null,
    };
  });

  const small = scope !== 'club' && people.length > 0 && people.length < MIN_REASON_SPLIT;
  const hidden = !reasonsAvailable ? 'migration_pending' as const : small ? 'small_group' as const : null;
  return {
    range, scope, total: people.length, reasonsAvailable, reasonsHidden: hidden,
    reasons: hidden ? null : {
      counts: LEAVE_REASON_CODES.map((reason) => ({ reason, n: people.filter((p) => !p.reasonMissing && p.reason === reason).length })),
      missing: people.filter((p) => p.reasonMissing).length,
    },
    medianTenureMonths: median(people.map((p) => p.tenureMonths).filter((x): x is number => x !== null)),
    undated, people,
  };
}

export interface SourceCount { joined: number; stillMembers: number; /** Ran in the last 14 days; null when the runs could not be read. */ active: number | null }
export interface SourcesAnswer {
  range: DateRange; scope: LeaveScope; joined: number;
  /** False before migration 461. */
  available: boolean;
  /** Only sources somebody came from, largest first; null while not available. */
  sources: Array<{ source: AcquisitionSource } & SourceCount> | null;
  /** Joined in the range with no source on record: every member from before the club started asking. */
  notRecorded: SourceCount | null;
}

export async function loadSources(db: Db, scope: LeaveScope, range: DateRange, now: Date = new Date()): Promise<SourcesAnswer> {
  const [{ rows }, sources, ran] = await Promise.all([loadMembers(db, scope, false), loadAcquisition(db), ranLately(db, now)]);
  const joined = rows.filter((m) => {
    const since = tenureOf({ createdAt: m.created_at, approvedAt: m.approved_at, isAcademy: m.is_academy, academyJoinedOn: m.academy_joined_on }, now)?.since;
    return !!since && inRange(since, range);
  });
  const count = (ms: MemberRow[]): SourceCount => {
    const still = ms.filter((m) => m.status !== REMOVED_STATUS);
    return { joined: ms.length, stillMembers: still.length, active: ran ? still.filter((m) => ran.has(m.id)).length : null };
  };
  return {
    range, scope, joined: joined.length, available: sources !== null,
    sources: sources && ACQUISITION_SOURCES
      .map((source) => ({ source, ...count(joined.filter((m) => sources.get(m.id)?.source === source)) }))
      .filter((s) => s.joined > 0).sort((a, b) => b.joined - a.joined),
    notRecorded: sources && count(joined.filter((m) => !sources.has(m.id))),
  };
}

/** Who has a run in the last 14 days. `start_time` is the runner's wall clock, so it is compared as a date string. */
async function ranLately(db: Db, now: Date): Promise<Set<string> | null> {
  const since = israelToday(new Date(now.getTime() - 13 * 86_400_000));
  try {
    const rows = await fetchAllRows<{ athlete_id: string }>((a, b) => db.from('athlete_activities').select('id, athlete_id')
      .in('activity_type', [...RUN_TYPES]).gt('distance', 0).gte('start_time', since).order('id').range(a, b));
    return new Set(rows.map((r) => r.athlete_id));
  } catch (err) {
    console.error('[lifecycle] recent runs not read:', errCode(err));
    return null;
  }
}

const uniq = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((x): x is string => !!x))];

export async function namesById(db: Db, ids: Array<string | null | undefined>): Promise<Map<string, string | null>> {
  const want = uniq(ids);
  if (!want.length) return new Map();
  const { data } = await db.from('athletes').select('id, name').in('id', want);
  return new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name ?? null]));
}

async function groupNames(db: Db, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const want = uniq(ids);
  if (!want.length) return new Map();
  const { data } = await db.from('groups').select('id, name').in('id', want);
  return new Map(((data ?? []) as Array<{ id: string; name: string }>).map((g) => [g.id, groupDisplayName(g.name)]));
}
