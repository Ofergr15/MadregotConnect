/**
 * The staff workouts table (TP-VS-MADREGOT §2 rank 2): every run of the runners a staff
 * member may see in a date range — date, runner, pack, km, time, pace, HR, plan %, source —
 * sortable, filterable by pack, paged.
 *
 *  - runs: `athlete_activities` of running types (PR_RUN_TYPES), read with `fetchAllRows`
 *    (PostgREST stops at 1000 rows without a word), twins removed;
 *  - plan %: `loadFeedPlanVerdicts` as staff — the feed ring's own score, so one run is
 *    never two numbers on two screens. Graded for the page only, or for the whole range
 *    when the table is sorted by it;
 *  - what the runner hid on the run (`payload.hiddenFields` on its feed item) stays hidden
 *    here too: pace hidden → no pace and no plan %, heart rate hidden → no HR. Applied
 *    BEFORE sorting, so the order cannot give a hidden value away. A failed read of those
 *    flags hides both (unknown never publishes);
 *  - load: the stored ⚡ of the page's runs (./workouts-load), only for the runners whose load the caller may already
 *    read (`loadIds`, the academy's `mayCoach` line); null for anyone else, and on a run with a hidden pace or HR,
 *    since the load is made of them.
 */

import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr, addDaysToDateStr, memberPackName, resolveGroup } from '@/lib/utils';
import { isCalendarDate } from '@/lib/calendar-date';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { inScope } from '@/lib/academy/staff-scope';
import { keptCopies } from '@/lib/academy/twins';
import { loadFeedPlanVerdicts, type VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import { readHiddenFields } from '@/lib/feed/project';
import { isRosterMember, readAthletes } from './roster-server';
import { storedRunLoads } from './workouts-load';

type Db = ReturnType<typeof createServerClient>;

export const SORT_KEYS = ['date', 'runner', 'pack', 'km', 'time', 'pace', 'hr', 'plan', 'source'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export const MAX_RANGE_DAYS = 31;
export const DEFAULT_RANGE_DAYS = 7;
export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;
const CHUNK = 200;

export interface WorkoutRow {
  activityId: string;
  date: string;
  startTime: string;
  athleteId: string;
  name: string;
  pack: string | null;
  squad: number | null;
  groupId: string | null;
  km: number;
  /** Moving time when the watch gave one, else elapsed, in seconds. */
  timeSec: number;
  /** sec/km, null when unknown or hidden by the runner. */
  paceSec: number | null;
  hr: number | null;
  /** The feed ring's score, 0..100; null when ungraded, not graded on this page, or pace hidden. */
  planPct: number | null;
  source: string | null;
  /** The run's stored load (עומס); null when none is stored, it is hidden, or the caller may not read this runner's. */
  load: number | null;
}

export interface WorkoutsQuery {
  from: string;
  to: string;
  groupId: string | null;
  sort: SortKey;
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export interface WorkoutsPayload {
  meta: WorkoutsQuery & { total: number; pages: number };
  rows: WorkoutRow[];
}

/** Query string → a query, or an error message (pure). */
export function parseWorkoutsQuery(params: URLSearchParams, today: string): WorkoutsQuery | { error: string } {
  const to = params.get('to') || today;
  const from = params.get('from') || addDaysToDateStr(to, -(DEFAULT_RANGE_DAYS - 1));
  if (!isCalendarDate(from) || !isCalendarDate(to)) return { error: 'from/to must be YYYY-MM-DD' };
  if (from > to) return { error: 'from is after to' };
  if (addDaysToDateStr(from, MAX_RANGE_DAYS - 1) < to) return { error: `range is at most ${MAX_RANGE_DAYS} days` };
  const sort = (params.get('sort') || 'date') as SortKey;
  if (!SORT_KEYS.includes(sort)) return { error: 'bad sort' };
  const dirRaw = params.get('dir');
  if (dirRaw && dirRaw !== 'asc' && dirRaw !== 'desc') return { error: 'bad dir' };
  const dir = (dirRaw as 'asc' | 'desc' | null) ?? (sort === 'date' || sort === 'km' || sort === 'time' || sort === 'plan' ? 'desc' : 'asc');
  const groupId = params.get('pack') || null;
  if (groupId && !/^[0-9a-zA-Z-]{1,64}$/.test(groupId)) return { error: 'bad pack' };
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(params.get('pageSize')) || DEFAULT_PAGE_SIZE)));
  return { from, to, groupId, sort, dir, page, pageSize };
}

const keyOf: Record<SortKey, (r: WorkoutRow) => string | number | null> = {
  date: (r) => r.startTime,
  runner: (r) => r.name,
  pack: (r) => r.squad ?? 99,
  km: (r) => r.km,
  time: (r) => r.timeSec,
  pace: (r) => r.paceSec,
  hr: (r) => r.hr,
  plan: (r) => r.planPct,
  source: (r) => r.source,
};

/**
 * Sorted on `sort` with nulls last in either direction, then newest first, then by id —
 * a total order, so a page boundary never drops or repeats a row (pure).
 */
export function sortWorkouts(rows: WorkoutRow[], sort: SortKey, dir: 'asc' | 'desc'): WorkoutRow[] {
  const k = keyOf[sort];
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = k(a);
    const y = k(b);
    if (x == null && y != null) return 1;
    if (y == null && x != null) return -1;
    if (x != null && y != null && x !== y) {
      const c = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y, 'he') : (x as number) - (y as number);
      if (c !== 0) return sign * c;
    }
    if (sort === 'pack' && a.pack !== b.pack) return String(a.pack ?? '').localeCompare(String(b.pack ?? ''));
    if (a.startTime !== b.startTime) return a.startTime < b.startTime ? 1 : -1;
    return a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0;
  });
}

interface ActivityRow {
  id: string;
  athlete_id: string;
  start_time: string;
  distance: number | null;
  duration: number | null;
  moving_duration: number | null;
  average_pace: number | null;
  average_hr: number | null;
  activity_type: string | null;
  source: string | null;
}

/** Activity id → hidden keys. On a failed read every id in that chunk hides pace and HR. */
async function hiddenFor(db: Db, ids: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    try {
      const { data, error } = await db.from('feed_items').select('activity_id, payload').in('activity_id', chunk);
      if (error) throw error;
      for (const f of (data || []) as Array<{ activity_id: string; payload: Record<string, unknown> | null }>) {
        const h = readHiddenFields(f.payload);
        if (h.size) out.set(f.activity_id, new Set([...(out.get(f.activity_id) || []), ...h]));
      }
    } catch {
      for (const id of chunk) out.set(id, new Set(['pace', 'heart_rate']));
    }
  }
  return out;
}

/** Plan % for these runs (laps read in chunks; the verdict loader is best-effort). */
async function planScores(db: Db, rows: ActivityRow[], viewerId: string | null, copies: Map<string, string>): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const lapsRes = await db.from('athlete_activities').select('id, laps').in('id', chunk.map((r) => r.id));
    // Without the laps a run would be graded by its average alone: no score instead.
    if (lapsRes.error) { for (const r of chunk) out.set(r.id, null); continue; }
    const laps = new Map((lapsRes.data || []).map((r: { id: string; laps: unknown }) => [r.id, r.laps]));
    const verdictRows: VerdictActivityRow[] = chunk.map((r) => ({ ...r, laps: laps.get(r.id) ?? null }));
    const v = await loadFeedPlanVerdicts(db, verdictRows, { athleteId: viewerId, isStaff: true }, undefined, copies).catch(() => new Map());
    for (const r of chunk) out.set(r.id, v.get(r.id)?.score ?? null);
  }
  return out;
}

export async function computeWorkoutsTable(
  db: Db,
  q: WorkoutsQuery,
  /** `loadIds`: the runners whose load the caller may read. null = everyone in scope; unset = nobody. */
  opts: { scope: Set<string> | null; viewerId: string | null; loadIds?: Set<string> | null },
): Promise<WorkoutsPayload> {
  const empty = (total = 0): WorkoutsPayload => ({ meta: { ...q, total, pages: Math.max(1, Math.ceil(total / q.pageSize)) }, rows: [] });
  const [{ rows: athleteRows }, groupsRes] = await Promise.all([readAthletes(db), db.from('groups').select('id, name')]);
  const athletes = inScope(athleteRows.filter(isRosterMember), opts.scope, (a) => a.id)
    .filter((a) => !q.groupId || a.group_id === q.groupId);
  if (!athletes.length) return empty();
  const groupNames = new Map<string, string>(((groupsRes.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
  const meta = new Map(athletes.map((a) => {
    const groupName = a.groups?.name ?? (a.group_id ? groupNames.get(a.group_id) : null) ?? null;
    const rg = groupName ? resolveGroup(groupName) : null;
    return [a.id, {
      name: a.name || '',
      pack: groupName ? memberPackName(groupName) : null,
      squad: rg && rg.index >= 0 ? rg.index + 1 : null,
      groupId: a.group_id ?? null,
    }];
  }));

  // start_time holds the athlete's local wall clock as UTC (activityLocalDateStr), so the
  // range is read as written.
  const raw = await fetchAllRows<ActivityRow>((a, b) => db
    .from('athlete_activities')
    .select('id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, activity_type, source')
    .in('athlete_id', [...meta.keys()])
    .in('activity_type', PR_RUN_TYPES)
    .gte('start_time', `${q.from}T00:00:00Z`)
    .lte('start_time', `${q.to}T23:59:59Z`)
    .order('id')
    .range(a, b));
  const copies = keptCopies(raw);
  const acts = raw.filter((r) => {
    if (copies.has(r.id)) return false;
    const d = activityLocalDateStr(r.start_time);
    return d >= q.from && d <= q.to && (Number(r.distance) || 0) > 0;
  });
  if (!acts.length) return empty();

  const hidden = await hiddenFor(db, acts.map((r) => r.id));
  const byId = new Map(acts.map((r) => [r.id, r]));
  let rows: WorkoutRow[] = acts.map((r) => {
    const m = meta.get(r.athlete_id)!;
    const h = hidden.get(r.id);
    const moving = r.moving_duration != null ? Number(r.moving_duration) : null;
    return {
      activityId: r.id,
      date: activityLocalDateStr(r.start_time),
      startTime: r.start_time,
      athleteId: r.athlete_id,
      name: m.name,
      pack: m.pack,
      squad: m.squad,
      groupId: m.groupId,
      km: Math.round((Number(r.distance) || 0) / 10) / 100,
      timeSec: Math.round(moving && moving > 0 ? moving : Number(r.duration) || 0),
      paceSec: h?.has('pace') || r.average_pace == null ? null : Math.round(Number(r.average_pace)),
      hr: h?.has('heart_rate') || r.average_hr == null ? null : Math.round(Number(r.average_hr)),
      planPct: null,
      source: r.source ?? null,
      load: null,
    };
  });
  const gradeable = (ids: string[]) => ids.filter((id) => !hidden.get(id)?.has('pace')).map((id) => byId.get(id)!);

  if (q.sort === 'plan') {
    const scores = await planScores(db, gradeable(rows.map((r) => r.activityId)), opts.viewerId, copies);
    rows = rows.map((r) => ({ ...r, planPct: scores.get(r.activityId) ?? null }));
  }
  const sorted = sortWorkouts(rows, q.sort, q.dir);
  const total = sorted.length;
  let page = sorted.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
  if (q.sort !== 'plan' && page.length) {
    const scores = await planScores(db, gradeable(page.map((r) => r.activityId)), opts.viewerId, copies);
    page = page.map((r) => ({ ...r, planPct: scores.get(r.activityId) ?? null }));
  }
  const mayLoad = (r: WorkoutRow) => {
    const h = hidden.get(r.activityId);
    return (opts.loadIds === null || !!opts.loadIds?.has(r.athleteId)) && !h?.has('pace') && !h?.has('heart_rate');
  };
  // Best effort: a failed read costs the column, not the table.
  const loads = await storedRunLoads(db, page.filter(mayLoad).map((r) => byId.get(r.activityId)!)).catch(() => new Map<string, number>());
  page = page.map((r) => ({ ...r, load: loads.get(r.activityId) ?? null }));
  return { meta: { ...q, total, pages: Math.max(1, Math.ceil(total / q.pageSize)) }, rows: page };
}
