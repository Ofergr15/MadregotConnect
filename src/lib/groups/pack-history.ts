import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, planWeekStartOf, resolveGroup } from '@/lib/utils';
import type { Lane } from '@/lib/academy/group-lane';
import { COACH_ID } from '@/lib/constants';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { PacksNotRead } from '@/lib/plans/pack-key';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { isAcademyOnly } from '@/lib/plans/scope';
import { paceGroupMap, type PaceGroupKey } from '@/lib/plans/pace-group';
import { noteSwallowed } from '@/lib/errors/swallowed';

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * Which pack a member was in on a given day (migration 145).
 *
 * A run is judged against the pack its runner was in WHEN they ran it. Reading
 * athletes.group_id instead — the pack today — re-scored a moved member's whole
 * history against the new pack's paces. Members who never moved have no rows, so
 * they resolve to group_id exactly as before.
 */

export interface PackHistoryRow {
  athlete_id: string;
  group_id: string | null;
  from_date: string;
  created_at?: string | null;
}

/** The start of "always": the previous pack's row written on a first move. */
export const PACK_HISTORY_EPOCH = '2000-01-01';

/**
 * The group in effect on `date` (YYYY-MM-DD): the latest row starting on or before
 * it, a later write winning a same-day tie (two moves in one afternoon). No row
 * that early — or no rows at all — is the current group.
 *
 * From the last move on it is the current group too, whatever the last row says: a pack changed with no row of its own
 * (a failed write; before 24.12.2026 a sign-in or an approval with a pack) has no date, and the last row would name the
 * pack they had before it.
 */
function packAsWritten(rows: PackHistoryRow[], currentGroupId: string | null, date: string): string | null {
  if (!rows.some((r) => r.from_date > date)) return currentGroupId;
  const row = rowOn(rows, date);
  return row ? row.group_id : currentGroupId;
}

function rowOn(rows: PackHistoryRow[], date: string): PackHistoryRow | null {
  let best: PackHistoryRow | null = null;
  for (const r of rows) {
    if (r.from_date > date) continue;
    if (
      !best
      || r.from_date > best.from_date
      || (r.from_date === best.from_date && (r.created_at ?? '') > (best.created_at ?? ''))
    ) best = r;
  }
  return best;
}

/**
 * `packAsWritten`, and for a runner with no pack when the week (Sunday to Saturday) began who was placed during it: the days
 * before that are the first pack's they were in that week, also when they moved on after it. It is the only pack there was
 * to go by; "no pack" is read as the middle one, and their week was another pack's until Saturday.
 * Whoever had a pack when the week began is not touched: which one counts after a move is not settled here.
 */
export function packOn(rows: PackHistoryRow[], currentGroupId: string | null, date: string): string | null {
  const written = packAsWritten(rows, currentGroupId, date);
  if (rowOn(rows, date)?.group_id || !rows.some((r) => r.group_id && r.from_date > date)) return written;
  const start = planWeekStartOf(date);
  if (rowOn(rows, start)?.group_id) return written;
  for (let i = 1; i < 7; i++) {
    const day = addDaysToDateStr(start, i);
    if (rowOn(rows, day)?.group_id) return day > date ? packAsWritten(rows, currentGroupId, day) : written;
  }
  return written;
}

/**
 * Which pack somebody was in on `date`, for a count that is closed and not for paces: whoever has no row that early but was
 * moved after it had no pack then (a first move from a pack writes that pack from the epoch), and is not given the later one.
 * Nobody's rows can tell of a move that was not recorded: with no move after `date` it is the pack of today.
 */
export function packHeldOn(rows: PackHistoryRow[], currentGroupId: string | null, date: string): string | null {
  if (!rows.some((r) => r.from_date > date)) return currentGroupId;
  return rowOn(rows, date)?.group_id ?? null;
}

/**
 * No club week for this trainee: in the academy, with no club group when the week started
 * (lib/plans/scope `isAcademyOnly`, on the group of that week and not today's). As written: placed during the week is still no group when it started.
 */
export function noClubWeek(who: { is_academy?: boolean | null; group_id?: string | null } | null | undefined, history: PackHistoryRow[], weekStart: string): boolean {
  if (!who || !('group_id' in who)) return false;
  return isAcademyOnly({ is_academy: who.is_academy, group_id: packAsWritten(history, who.group_id ?? null, weekStart) });
}

/** Group name → lane, the same rule every reader used: unknown is lane 2. */
export function laneOfName(name: string | null | undefined): Lane {
  const index = resolveGroup(name).index;
  return (index >= 0 ? index + 1 : 2) as Lane;
}

/** The pack's number as its runner is told it. The fourth pack (pace-group.ts) runs pack 3's list and is still called 4. */
export const calledPack = (name: string | null | undefined): Lane | 4 => (/(?:group|דבוקה)[ -]?4(?!\d)/i.test(name ?? '') ? 4 : laneOfName(name));

const isMissingTable = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === 'PGRST205' || error.code === '42P01' || /athlete_pack_history/i.test(error.message || ''));

/** `orThrow`: for a caller that picks paces by it. A failed read throws; a table that is not there yet is still nobody's history. */
export async function readPackHistory(supabase: SupabaseServer, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<PackHistoryRow[]> {
  if (athleteIds.length === 0) return [];
  const { data, error } = await supabase
    .from('athlete_pack_history')
    .select('athlete_id, group_id, from_date, created_at')
    .in('athlete_id', athleteIds);
  // Before 145 is pasted, and on any read failure, nobody has history: everyone
  // resolves to their current pack, which is what the app did until now.
  if (error && opts.orThrow && !isMissingTable(error)) throw error;
  if (error) return [];
  return (data || []) as PackHistoryRow[];
}

/**
 * `(athleteId, date) => lane` for a set of athletes, in reads that go out together
 * (athletes, groups, history, the review group) — the feed calls this on its critical path.
 *
 * Throws PacksNotRead when any of them fails: with nothing read everybody came out in the middle pack, and a
 * runner of another one was shown, graded and stored by its paces. Having no pack is still the middle one.
 */
export async function loadPackLanes(
  supabase: SupabaseServer,
  athleteIds: string[],
): Promise<(athleteId: string, date: string) => Lane> {
  const laneOn = await loadPackLanesOrNone(supabase, athleteIds);
  return (athleteId, date) => laneOn(athleteId, date) ?? laneOfName(null);
}

/** The same, for a reader that must not call a pack theirs: somebody with no pack that day is null. */
export async function loadPackLanesOrNone(
  supabase: SupabaseServer,
  athleteIds: string[],
): Promise<(athleteId: string, date: string) => Lane | null> {
  const ids = [...new Set(athleteIds)];
  if (ids.length === 0) return () => null;
  const [athletesRes, groupsRes, history, testOnly] = await Promise.all([
    supabase.from('athletes').select('id, group_id').in('id', ids),
    supabase.from('groups').select('id, name, coach_id, pace_profile'),
    readPackHistory(supabase, ids, { orThrow: true }),
    testOnlyGroupIds(supabase, { orThrow: true }),
  ]).catch((e) => { throw new PacksNotRead(e); });
  for (const { error } of [athletesRes, groupsRes]) if (error && !isSchemaMissing(error)) throw new PacksNotRead(error);
  const current = new Map((athletesRes.data || []).map((a: { id: string; group_id: string | null }) => [a.id, a.group_id]));
  type GroupRow = { id: string; name: string | null; coach_id?: string | null; pace_profile?: { marathonGoal?: string | number | null } | null };
  const groupRows = (groupsRes.data || []) as GroupRow[];
  const nameById = new Map(groupRows.map((g) => [g.id, g.name]));
  const keyById = laneKeysLikeTheWatch(groupRows, testOnly);
  const byAthlete = new Map<string, PackHistoryRow[]>();
  for (const r of history) {
    const list = byAthlete.get(r.athlete_id);
    if (list) list.push(r); else byAthlete.set(r.athlete_id, [r]);
  }
  return (athleteId, date) => {
    const groupId = packOn(byAthlete.get(athleteId) || [], current.get(athleteId) ?? null, date);
    if (!groupId) return null;
    // The lane the WATCH got its paces from (pace-group.ts), so a run is graded
    // against the targets that were on the wrist. Grading by name alone put a
    // pack-3 runner whose group isn't named "SUB 2:45"/"Group 3" on lane 2.
    const key = keyById[groupId];
    return key ? LANE_OF_KEY[key] : laneOfName(nameById.get(groupId));
  };
}

const LANE_OF_KEY: Record<PaceGroupKey, Lane> = { group1: 1, group2: 2, group3: 3 };

/**
 * group id → plan variant, by the same rule and over the same groups the watch push uses: `testOnly`
 * (testOnlyGroupIds, the App Review group) is no pack. With a goal it took a lane here; without one it
 * switched the whole goal rule off.
 */
export function laneKeysLikeTheWatch(
  groups: Array<{ id: string; coach_id?: string | null; pace_profile?: { marathonGoal?: string | number | null } | null }>,
  testOnly: Set<string> = new Set(),
): Record<string, PaceGroupKey> {
  const clubGroups = groups.filter((g) => (g.coach_id === undefined || g.coach_id === COACH_ID) && !testOnly.has(g.id));
  // Ranking means something only when every pack states a goal; otherwise keep the name rule.
  const hasGoal = (g: (typeof clubGroups)[number]) => {
    const goal = g.pace_profile?.marathonGoal;
    return goal !== null && goal !== undefined && goal !== '';
  };
  if (clubGroups.length === 0 || !clubGroups.every(hasGoal)) return {};
  return paceGroupMap(clubGroups.map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null })));
}

/**
 * Write a move. Called wherever an existing member's pack changes (a coach's move in PUT
 * /api/athletes, a member's Saturday change in the tick, an approval, the join screens), AFTER group_id is updated.
 *
 * On a member's first move the previous pack is written from the epoch first, so
 * the days before `fromDate` still resolve to it. Best effort: a failure here
 * leaves the move itself in place and only costs the history of this one change.
 */
export async function recordPackChange(
  supabase: SupabaseServer,
  p: { athleteId: string; fromGroupId: string | null; toGroupId: string | null; fromDate: string; by: 'coach' | 'self' },
): Promise<void> {
  if (p.fromGroupId === p.toGroupId) return;
  try {
    const { count, error } = await supabase
      .from('athlete_pack_history')
      .select('id', { count: 'exact', head: true })
      .eq('athlete_id', p.athleteId);
    if (isMissingTable(error)) return;
    // Not counted is not "none": a second row from the epoch would be written over the history they have.
    if (error || count == null) return noteSwallowed('pack-history', error ?? new Error('the rows were not counted'));
    const rows: Array<Record<string, unknown>> = [];
    if (!count && p.fromGroupId) {
      rows.push({ athlete_id: p.athleteId, group_id: p.fromGroupId, from_date: PACK_HISTORY_EPOCH, changed_by: 'seed' });
    }
    rows.push({ athlete_id: p.athleteId, group_id: p.toGroupId, from_date: p.fromDate, changed_by: p.by });
    const { error: notWritten } = await supabase.from('athlete_pack_history').insert(rows);
    if (notWritten) noteSwallowed('pack-history', notWritten);
  } catch (err) { noteSwallowed('pack-history', err); /* best effort — see above */ }
}

/**
 * Which pack a leader marked each runner present with, per (athlete, date) — the
 * attendance evidence a run's graded lane may move on (ran-lane.ts, Q27-2). Only a
 * leader's 'present' mark counts: a 'watch' auto-mark is inferred from the run's start
 * time, which every pack sharing a meeting point would match equally. Two packs on one
 * day is no answer. Empty when the table (216) is missing or unreadable, or the packs are: no evidence, never
 * another pack. `orThrow`: a failed read throws; a table that is not there yet is still no evidence.
 */
export async function loadAttendedLanes(
  supabase: SupabaseServer,
  athleteIds: string[],
  dates: string[],
  opts: { orThrow?: boolean } = {},
): Promise<(athleteId: string, date: string) => Lane | null> {
  const ids = [...new Set(athleteIds)];
  const days = [...new Set(dates)];
  const none = () => null;
  if (!ids.length || !days.length) return none;
  try {
    const [marks, groupsRes, testOnly] = await Promise.all([
      supabase.from('pack_attendance').select('athlete_id, session_date, pack_id')
        .in('athlete_id', ids).in('session_date', days).eq('status', 'present').eq('source', 'leader'),
      supabase.from('groups').select('id, name, coach_id, pace_profile'),
      testOnlyGroupIds(supabase, { orThrow: true }),
    ]);
    if (opts.orThrow) for (const { error } of [marks, groupsRes]) if (error && !isSchemaMissing(error)) throw error;
    if (marks.error || groupsRes.error || !marks.data?.length) return none;
    type GroupRow = { id: string; name: string | null; coach_id?: string | null; pace_profile?: { marathonGoal?: string | number | null } | null };
    const groupRows = (groupsRes.data || []) as GroupRow[];
    const keyById = laneKeysLikeTheWatch(groupRows, testOnly);
    const nameById = new Map(groupRows.map((g) => [g.id, g.name]));
    const laneOf = (packId: string): Lane => (keyById[packId] ? LANE_OF_KEY[keyById[packId]] : laneOfName(nameById.get(packId)));
    const byKey = new Map<string, Set<Lane>>();
    for (const r of marks.data as Array<{ athlete_id: string; session_date: string; pack_id: string }>) {
      const k = `${r.athlete_id}|${String(r.session_date).slice(0, 10)}`;
      const set = byKey.get(k) ?? new Set<Lane>();
      set.add(laneOf(r.pack_id));
      byKey.set(k, set);
    }
    return (athleteId, date) => {
      const set = byKey.get(`${athleteId}|${date}`);
      return set && set.size === 1 ? [...set][0] : null;
    };
  } catch (err) {
    if (opts.orThrow) throw err;
    return none;
  }
}
