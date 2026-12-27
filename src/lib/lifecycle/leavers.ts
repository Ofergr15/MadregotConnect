import type { createServerClient } from '@/lib/supabase/server';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { heldRoles } from '@/lib/auth/roles';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { groupDisplayName } from '@/lib/utils';
import type { LeaveScope } from './access';
import { EVENTS_TABLE, EVENT_COLS, currentLeave, openUndo, type LifecycleEvent } from './events';
import { inRange, type DateRange } from './range';
import { LEAVE_REASON_CODES, MIN_REASON_SPLIT, type CanReturn, type LeaveReasonCode } from './reasons';
import { israelDateOf, tenureOf } from './tenure';

// Who left in a range, and why. The caller gates; `scope` narrows to the academy.
// A leaver is an approved member who is out NOW: a cancelled leave and somebody who came back are not in the list. Somebody
// an admin took out is, with no reason. Never an admin, a test account or a deleted account.
// Under 21 (by the mark, or by the birth date): in no list and in no count, until it is decided.

type Db = ReturnType<typeof createServerClient>;

interface MemberRow {
  id: string; name: string | null; email: string | null; role: string | null; extra_roles?: string[] | null; status: string | null;
  is_super_user: boolean | null; is_academy: boolean | null; group_id: string | null; created_at: string | null; approved_at: string | null;
  academy_joined_on: string | null; first_seen_at: string | null; last_seen_at: string | null; removed_at: string | null;
  birth_date: string | null; is_youth?: boolean | null;
}
const COLS = 'id, name, email, role, extra_roles, status, is_super_user, is_academy, group_id, created_at, approved_at, academy_joined_on, first_seen_at, last_seen_at, removed_at, birth_date';

export async function loadMembers(db: Db, scope: LeaveScope, onlyOut: boolean): Promise<MemberRow[]> {
  const read = (cols: string) => fetchAllRows<MemberRow>((a, b) => {
    const q = db.from('athletes').select(cols).eq('coach_id', COACH_ID).eq('approved', true);
    return (onlyOut ? q.eq('status', REMOVED_STATUS) : q).order('id').range(a, b).returns<MemberRow[]>();
  });
  const [rows, tests] = await Promise.all([
    read(`${COLS}, is_youth`).catch((err) => { if (isMissingColumn(err, 'is_youth')) return read(COLS); throw err; }),
    testAccountIds(db, { orThrow: true }),
  ]);
  return rows.filter((r) => !heldRoles(r.role, r.extra_roles).includes('admin') && !r.is_super_user && !tests.has(r.id) && !hasDeletedAddress(r)
    && !isUnder21(r) && (scope === 'club' || r.is_academy === true));
}

/** The whole history newest first, by athlete. Null = the table is not there. */
async function loadHistory(db: Db): Promise<Map<string, LifecycleEvent[]> | null> {
  const by = new Map<string, LifecycleEvent[]>();
  try {
    const rows = await fetchAllRows<LifecycleEvent>((a, b) => db.from(EVENTS_TABLE).select(EVENT_COLS).is('voided_at', null)
      .order('at', { ascending: false }).order('id').range(a, b).returns<LifecycleEvent[]>());
    for (const r of rows) by.set(r.athlete_id, [...(by.get(r.athlete_id) ?? []), r]);
    return by;
  } catch (err) {
    if (isSchemaMissing(err)) return null;
    throw err;
  }
}

export interface Leaver {
  id: string; name: string | null; academy: boolean; groupName: string | null;
  /** Israel date they left. */
  leftOn: string;
  recordedAt: string | null; recordedBy: string | null;
  /** Recorded on a later day than the leave itself. */
  backdated: boolean;
  reason: LeaveReasonCode | null; reasonMissing: boolean; note: string | null;
  canReturn: CanReturn | null; returnAfter: string | null;
  tenureMonths: number | null;
  /** Until when the leave can be cancelled; null = it cannot. */
  undoUntil: string | null;
}

export interface LeaversAnswer {
  range: DateRange; scope: LeaveScope; total: number;
  /** False before the table is there: who left is known, why is not. */
  reasonsAvailable: boolean;
  reasonsHidden: 'small_group' | 'migration_pending' | null;
  /** Every reason with its count, and how many have none. Null when hidden. */
  reasons: { counts: Array<{ reason: LeaveReasonCode; n: number }>; missing: number } | null;
  medianTenureMonths: number | null;
  /** Out, and nobody knows since when: in no range, so counted apart. */
  undated: number;
  people: Leaver[];
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

export async function loadLeavers(db: Db, scope: LeaveScope, range: DateRange, now: Date = new Date()): Promise<LeaversAnswer> {
  const [rows, history] = await Promise.all([loadMembers(db, scope, true), loadHistory(db)]);
  let undated = 0;
  const picked: Array<{ m: MemberRow; leftOn: string }> = [];
  for (const m of rows) {
    if (m.removed_at) {
      const leftOn = israelDateOf(m.removed_at);
      if (inRange(leftOn, range)) picked.push({ m, leftOn });
    } else if (m.first_seen_at || m.last_seen_at) undated++; // never seen and no date: a request that was closed, nobody left
  }
  picked.sort((a, b) => b.leftOn.localeCompare(a.leftOn) || a.m.id.localeCompare(b.m.id));

  const leaves = new Map(picked.map(({ m }) => [m.id, currentLeave(history?.get(m.id) ?? [], m.removed_at)]));
  const [names, groups] = await Promise.all([
    namesById(db, [...leaves.values()].map((l) => l?.details.by_athlete_id)), groupNames(db, picked.map((p) => p.m.group_id)),
  ]);
  const people = picked.map(({ m, leftOn }): Leaver => {
    const leave = leaves.get(m.id) ?? null;
    const d = leave?.details;
    const recordedAt = leave?.left?.at ?? d?.at ?? null;
    return {
      id: m.id, name: m.name, academy: !!m.is_academy, groupName: (m.group_id && groups.get(m.group_id)) || null,
      leftOn, recordedAt, recordedBy: (d?.by_athlete_id && names.get(d.by_athlete_id)) || null,
      backdated: !!recordedAt && israelDateOf(recordedAt) > leftOn,
      reason: d?.reason ?? null, reasonMissing: !d?.reason, note: d?.note ?? null, canReturn: d?.can_return ?? null, returnAfter: d?.return_after ?? null,
      tenureMonths: tenureOf({ createdAt: m.created_at, approvedAt: m.approved_at, isAcademy: m.is_academy, academyJoinedOn: m.academy_joined_on, removedAt: leftOn }, now)?.months ?? null,
      undoUntil: openUndo(history?.get(m.id) ?? [], m.removed_at, now.getTime()),
    };
  });

  const small = scope !== 'club' && people.length > 0 && people.length < MIN_REASON_SPLIT;
  const hidden = history === null ? 'migration_pending' as const : small ? 'small_group' as const : null;
  return {
    range, scope, total: people.length, reasonsAvailable: history !== null, reasonsHidden: hidden,
    reasons: hidden ? null : {
      counts: LEAVE_REASON_CODES.map((reason) => ({ reason, n: people.filter((p) => p.reason === reason).length })),
      missing: people.filter((p) => p.reasonMissing).length,
    },
    medianTenureMonths: median(people.map((p) => p.tenureMonths).filter((x): x is number => x !== null)),
    undated, people,
  };
}

const uniq = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((x): x is string => !!x))];

/** Asked in portions: the ids travel in the address of the request. */
async function byIds<R extends { id: string }>(ids: string[], read: (some: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await read(ids.slice(i, i + 100));
    if (error) throw error;
    out.push(...((data ?? []) as R[]));
  }
  return out;
}

export async function namesById(db: Db, ids: Array<string | null | undefined>): Promise<Map<string, string | null>> {
  const rows = await byIds<{ id: string; name: string | null }>(uniq(ids), (some) => db.from('athletes').select('id, name').in('id', some)).catch(() => []);
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function groupNames(db: Db, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const rows = await byIds<{ id: string; name: string }>(uniq(ids), (some) => db.from('groups').select('id, name').in('id', some));
  return new Map(rows.map((g) => [g.id, groupDisplayName(g.name)]));
}
