/**
 * The reads and writes behind the load engine (lib/academy/load.ts prices; this fetches
 * and stores). Server-only.
 *
 * Migration 142 (`activity_loads`) ships AFTER this code, so every path feature-detects
 * it, the `hasTraineeCoachesTable` way:
 *   - with the table, a read first prices what is missing or stale (`ensureActivityLoads`,
 *     at most 300 a call, oldest first) and stores it, then reads the stored rows;
 *   - without it, the loads are computed in memory over the SAME 400 days the stored path
 *     keeps (`FALLBACK_DAYS = BACKFILL_DAYS`) and nothing is written. A shorter window seeds
 *     fitness at 0 a few months back and reads a long-history trainee several points
 *     fresher than the stored path (heavy: −7 vs −2), so the numbers would jump on the
 *     day 142 is pasted.
 * Under view-as (`write: false`) the missing rows are priced in memory and never stored.
 *
 * The ingest paths (Garmin sync, Strava webhook, Apple upload, manual) are untouched: a
 * new activity simply has no row, so the next read prices it, and the nightly sweep in
 * cron/academy-report covers trainees who never open the app.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { activityLocalDateStr, israelToday } from '@/lib/utils';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { readAllRows } from '@/lib/supabase/paginate';
import { pickPlan, planRowsFilter } from '@/lib/plans/scope';
import { plansForRunner } from '@/lib/plans/given-plan';
import { isManualPlan } from '@/lib/plans/scope-server';
import { raceIn, raceKey, staffRaces } from '@/lib/plans/race-days';
import { clubWeekRuleOn, noClubWeekFor } from '@/lib/plans/club-week';
import { isPlanOutside, planOutsideFrom } from '@/lib/watch/monitor-only';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { youthAthleteIds } from '@/lib/youth/world';
import { planEstimateOptions } from '@/lib/plans/step-estimate';
import type { ParsedWorkout } from '@/lib/ai/types';
import { thresholdPaceSec } from './tests';
import { extractWorkouts } from './report';
import { loadShownPacks } from './book-server';
import { planPaceBasis } from './plan-basis';
import { twinIds, type TwinCandidate } from './twins';
import {
  LOAD_VERSION, MAX_HR_DAYS, activityBreakdown, activityLoad, isRunType, maxHrOf, plannedLoad, restateOptions, restateSteps,
  shiftDate, thresholdOn,
  type ActivityBreakdown, type LoadActivity, type LoadSource, type TestPoint,
} from './load';
import { PRICING_PROTOCOLS, pricingRows } from './coach-baseline';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const ACTIVITY_LOADS_TABLE = 'activity_loads';

/** How far back a stored history reaches. */
export const BACKFILL_DAYS = 400;
/** Without migration 142: how far back the in-memory pricing reads laps — the stored path's window. */
export const FALLBACK_DAYS = BACKFILL_DAYS;
/** A screen prices at most this many rounds of MAX_NEW before it says "still computing". */
export const SCREEN_ROUNDS = 3;
/** Trainees priced side by side on a coach's board: a 41-trainee fan-out hung up sockets. */
export const FAN_OUT = 4;
/** At most this many activities priced per call (the rest wait for the next read or the sweep). */
export const MAX_NEW = 300;
/** Activities whose laps/splits are read in one query. */
export const PAGE = 100;
/** Rows per page when listing light columns or stored loads. */
const LIST_PAGE = 1000;
/** The resting HR of a run = the median of the 30 mornings before it. */
const RHR_DAYS = 30;
const RHR_MIN_MORNINGS = 3;

const LIGHT_COLUMNS = 'id, start_time, activity_type, max_hr, average_hr, distance, duration, source';
export const HEAVY_COLUMNS = 'id, start_time, activity_type, distance, duration, moving_duration, average_hr, max_hr, laps, splits, source';

/** One priced activity, as stored or as computed. */
export interface ActivityLoadRow {
  activityId: string;
  athleteId: string;
  date: string;
  load: number | null;
  source: LoadSource;
  thresholdSec: number | null;
  basisTestDate: string | null;
  version: number;
}

// ── Feature detection ──────────────────────────────────────────────────────────────────

const tableSeen = new WeakMap<object, Promise<boolean>>();

/** A read that failed for a reason other than a missing table or column: worth one more try. */
export const isTransient = (error: unknown): boolean =>
  !!error && !isMissingTable(error) && !isMissingColumn(error);

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * One PostgREST read, tried up to 3 times on a transient error (a socket hang-up, a
 * timeout). A missing table or column answers at once: that is schema, not the network.
 */
export async function withRetry<T extends { error: unknown }>(read: () => PromiseLike<T>, tries = 3): Promise<T> {
  let last: T | null = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      last = await read();
    } catch (err) {
      last = { data: null, error: err } as unknown as T;
    }
    if (!isTransient(last.error)) return last;
    if (i < tries - 1) await sleep(150 * (i + 1));
  }
  return last as T;
}

/** `fn` over `items`, at most `limit` at a time, results in order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Is migration 142 there? Memoised per client, i.e. per request. Only a missing table
 * says no: a probe that hung up is tried again, and if it keeps failing the read throws —
 * a network error must never quietly switch the screen to the in-memory path (that gave
 * C1 different numbers from one refresh to the next).
 */
export function hasActivityLoadsTable(supabase: Db): Promise<boolean> {
  const memo = tableSeen.get(supabase);
  if (memo) return memo;
  const probe = (async () => {
    const { error } = await withRetry(() => supabase.from(ACTIVITY_LOADS_TABLE).select('activity_id').limit(1));
    if (!error) return true;
    if (isMissingTable(error)) return false;
    tableSeen.delete(supabase);
    throw new LoadReadError('activity_loads probe', error);
  })();
  tableSeen.set(supabase, probe);
  return probe;
}

/** A load read that kept failing: the route answers an error instead of a different number. */
export class LoadReadError extends Error {
  constructor(what: string, public cause: unknown) {
    super(`${what} failed: ${(cause as { message?: string } | null)?.message ?? String(cause)}`);
    this.name = 'LoadReadError';
  }
}

// ── Inputs ─────────────────────────────────────────────────────────────────────────────

/**
 * Every usable test per athlete, oldest first: approved, not excluded, 30-minute — the
 * `loadTestBasis` rule in coach-tools-server.ts, so the load and the plan's paces stand
 * on the same test. `thresholdOn` picks the one valid on a given day.
 */
export async function loadTestsFor(supabase: Db, athleteIds: string[], onUnread?: () => void): Promise<Record<string, TestPoint[]>> {
  const out: Record<string, TestPoint[]> = Object.fromEntries(athleteIds.map(id => [id, [] as TestPoint[]]));
  if (!athleteIds.length) return out;
  const read = (columns: string) => readAllRows<Record<string, unknown>>((from, to) => supabase
    .from('academy_tests')
    .select(columns)
    .in('athlete_id', athleteIds)
    .in('protocol', [...PRICING_PROTOCOLS])
    .order('test_date', { ascending: true }).order('id').range(from, to));
  let { data, error }: { data: any[] | null; error: unknown } = await read('athlete_id, test_date, protocol, duration_sec, distance_m, excluded_reason, status');
  if (error && isMissingColumn(error)) {
    ({ data, error } = await read('athlete_id, test_date, protocol, duration_sec, distance_m, excluded_reason'));
  }
  if (isTransient(error)) onUnread?.();
  if (error || !data) return out;
  // Oldest first again: pricingRows hands each athlete's rows back newest first.
  const rows = pricingRows(data as any[]).sort((a, b) => String(a.test_date).localeCompare(String(b.test_date)));
  for (const row of rows) {
    const pace = thresholdPaceSec({ durationSec: row.duration_sec, distanceM: row.distance_m });
    if (!pace || !(pace > 0) || !out[row.athlete_id]) continue;
    out[row.athlete_id].push({ date: String(row.test_date).slice(0, 10), thresholdSec: Math.round(pace) });
  }
  return out;
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Resting HR as of `date`: the median of the 30 mornings up to it. With fewer than 3 —
 * the wellness sweep only reaches back a week, so most old runs have none — the median of
 * the newest 30 stored mornings stands in. Null with no mornings at all.
 */
export function rhrOn(nights: Array<{ date: string; resting_hr: number | null }>, date: string): number | null {
  const from = shiftDate(date, -RHR_DAYS);
  const near = nights.filter(n => n.date >= from && n.date <= date && Number(n.resting_hr) > 0).map(n => Number(n.resting_hr));
  if (near.length >= RHR_MIN_MORNINGS) return median(near);
  const all = nights.filter(n => Number(n.resting_hr) > 0).sort((a, b) => b.date.localeCompare(a.date)).slice(0, RHR_DAYS);
  return all.length ? median(all.map(n => Number(n.resting_hr))) : null;
}

export async function readNights(supabase: Db, athleteIds: string[], since: string, onUnread?: () => void): Promise<Map<string, Array<{ date: string; resting_hr: number | null }>>> {
  const out = new Map<string, Array<{ date: string; resting_hr: number | null }>>();
  if (!athleteIds.length) return out;
  try {
    // Paged: a coach's trainees over 430 days are far past PostgREST's 1,000-row cap.
    const { data, error } = await readAll<any>((from, to) => supabase
      .from('athlete_wellness')
      .select('athlete_id, date, resting_hr')
      .in('athlete_id', athleteIds)
      .gte('date', since)
      .order('date', { ascending: true })
      .order('athlete_id', { ascending: true })
      .range(from, to));
    if (isTransient(error)) onUnread?.();
    if (error || !data) return out;
    for (const r of data as any[]) {
      const arr = out.get(r.athlete_id) || [];
      arr.push({ date: String(r.date).slice(0, 10), resting_hr: r.resting_hr ?? null });
      out.set(r.athlete_id, arr);
    }
  } catch (err) { onUnread?.(); noteSwallowed('academy.load.wellness', err); /* no wellness → no HR fallback */ }
  return out;
}

/**
 * Every page of a list query, `size` rows at a time, each page retried on a transient
 * error. The query must have a total order (a unique last sort key), or rows that tie
 * across a page boundary are read twice or not at all.
 */
export async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, size = LIST_PAGE): Promise<{ data: T[]; error: unknown }> {
  const all: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await withRetry(() => page(from, from + size - 1));
    if (error) return { data: all, error };
    const rows = data || [];
    all.push(...rows);
    if (rows.length < size) return { data: all, error: null };
  }
}

interface LightAct {
  id: string; start_time: string; activity_type: string | null; max_hr: number | null; average_hr?: number | null;
  distance?: number | null; duration?: number | null; source?: string | null;
}

/**
 * Of the activities stored as `pace_avg`, the ones that now carry laps or per-km splits
 * (Strava sends laps after the run is first stored): their one-segment estimate is stale.
 * Two or more entries, so a single whole-run lap still reads as the average. Only the
 * second element of each array is selected, never the laps themselves.
 */
export async function lapsArrived(supabase: Db, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await withRetry(() => supabase
      .from('athlete_activities')
      .select('id, lap2:laps->1, split2:splits->1')
      .in('id', ids.slice(i, i + 200)));
    if (error) {
      console.error('laps check for pace_avg loads failed:', errorCode(error));
      return out;
    }
    for (const r of (data || []) as any[]) if (r.lap2 != null || r.split2 != null) out.add(String(r.id));
  }
  return out;
}

/**
 * Max HR for the HR fallback: as of TODAY, over the last 180 days, for every run priced
 * now. As of each run's own date, a new trainee's first two runs would have no max (it
 * needs 3 runs) and so no load, and "learning" would start two runs late (mockup 1ג
 * counts from the first run). A max moves rarely; when it does, only new rows see it.
 */
export function maxHrNow(
  acts: Array<{ start_time: string; max_hr: number | null; activity_type: string | null }>,
  today: string,
): number | null {
  return maxHrOf(acts.map(a => ({ date: activityLocalDateStr(a.start_time), maxHr: a.max_hr, type: a.activity_type })), today);
}

/** Price a set of full activity rows with the athlete's tests, mornings and max HR. */
function priceAll(
  athleteId: string,
  acts: Array<LoadActivity & { id: string }>,
  ctx: { tests: TestPoint[]; nights: Array<{ date: string; resting_hr: number | null }>; maxHr: number | null; twins?: Set<string> },
): ActivityLoadRow[] {
  return acts.map((a) => {
    const date = activityLocalDateStr(a.start_time);
    // The second copy of one run (twins.ts) carries no load: the run is priced once.
    if (ctx.twins?.has(String(a.id))) {
      return { activityId: String(a.id), athleteId, date, load: null, source: 'not_run', thresholdSec: null, basisTestDate: null, version: LOAD_VERSION };
    }
    const r = activityLoad(a, {
      tests: ctx.tests,
      rhr: rhrOn(ctx.nights, date),
      maxHr: ctx.maxHr,
    });
    return {
      activityId: String(a.id), athleteId, date, load: r.load, source: r.source,
      thresholdSec: r.thresholdSec, basisTestDate: r.basisTestDate, version: LOAD_VERSION,
    };
  });
}

/** What the stale rule expects a row's basis to be: the test valid that day (none for a non-run). */
export function expectedBasis(act: { start_time: string; activity_type: string | null }, tests: TestPoint[]): ExpectedBasis {
  if (!isRunType(act.activity_type)) return null;
  const t = thresholdOn(activityLocalDateStr(act.start_time), tests);
  return t ? { date: t.date, thresholdSec: t.thresholdSec } : null;
}

/** The test a row should stand on: its date, and the threshold it gives. A bare date = date only. */
export type ExpectedBasis = { date: string; thresholdSec: number } | string | null;

/** `threshold_sec` is stored NUMERIC(6,1): anything within its rounding is the same threshold. */
const THRESHOLD_TOLERANCE_SEC = 0.06;

/**
 * Is a stored row stale? Its formula is older, or the test valid on its date is not the
 * one it was priced against — a new test, an excluded one, or an HR row a test now covers
 * (stored with no basis, now there is one). A row from the stored `not_run` side only
 * goes stale with the formula.
 *
 * The same test DATE is not enough: staff correcting an approved test re-save the same day
 * with a new distance (POST /api/academy/tests overwrites the row), and every ⚡ priced on
 * the old threshold has to move with it. So a pace-priced row whose stored threshold is not
 * the one its basis test gives now is stale too.
 *
 * `lapsNow`: a `pace_avg` row whose activity now has laps or splits (`lapsArrived`).
 *
 * `hrNow`: the heart-rate basis (a max HR and a resting HR) exists today and this run
 * carries heart rate. A run stored as `none` before it existed — a new trainee's first two
 * runs, priced before a third gave a max — is priced again then, or "learning" would wait
 * on runs that were never going to be re-read.
 */
export function isStale(
  row: { formula_version?: number | null; basis_test_date?: string | null; source?: string | null; threshold_sec?: number | string | null },
  expected: ExpectedBasis,
  hrNow = false,
  lapsNow = false,
): boolean {
  if ((Number(row.formula_version) || 0) < LOAD_VERSION) return true;
  if (row.source === 'not_run') return false;
  if (row.source === 'none' && hrNow) return true;
  // Priced as one average segment, and the laps (or splits) have arrived since.
  if (row.source === 'pace_avg' && lapsNow) return true;
  const expectedDate = expected && typeof expected === 'object' ? expected.date : expected;
  if ((row.basis_test_date ? String(row.basis_test_date).slice(0, 10) : null) !== expectedDate) return true;
  // Same day, corrected test: only a pace-priced row carries a threshold (an HR row's is null).
  if (expected && typeof expected === 'object' && row.threshold_sec != null && row.threshold_sec !== '') {
    return Math.abs(Number(row.threshold_sec) - expected.thresholdSec) > THRESHOLD_TOLERANCE_SEC;
  }
  return false;
}

const toStoredRow = (r: ActivityLoadRow) => ({
  activity_id: r.activityId,
  athlete_id: r.athleteId,
  activity_date: r.date,
  load: r.load,
  source: r.source,
  threshold_sec: r.thresholdSec,
  basis_test_date: r.basisTestDate,
  formula_version: r.version,
  computed_at: new Date().toISOString(),
});

export interface EnsureResult {
  /** The rows priced by this call (stored when `wrote`). */
  rows: ActivityLoadRow[];
  /** Missing or stale rows left for the next call. */
  pending: number;
  wrote: number;
  /** False when migration 142 is not there (nothing was priced). */
  stored: boolean;
  /** The tests, the mornings or the runs' laps could not be read: part of `pending` is a failure, not a history still being worked through. */
  unread?: true;
}

/**
 * Price the athlete's missing and stale activities (at most `maxNew`, oldest first) and
 * store them. Laps are read only for those, `PAGE` at a time. `write: false` (view-as)
 * prices the same rows and stores nothing.
 *
 * A failed read is not "no test" or "no heart rate": without the tests nothing is priced, and
 * without the mornings only the runs that need none. The rest stay `pending` for the next good
 * read. A caller that goes round again stops on `wrote: 0`, as it does for a failed write.
 */
export async function ensureActivityLoads(
  supabase: Db,
  athleteId: string,
  opts: {
    maxNew?: number;
    write?: boolean;
    today?: string;
    tests?: TestPoint[];
    /** `tests` could not be read (`loadTestsFor`'s `onUnread`). */
    testsUnread?: boolean;
    /**
     * Price the NEWEST missing first. The coach's board prices at most 100 per trainee on
     * one open; what is left over should be the oldest runs (whose weight on today's
     * numbers has all but decayed), not the last month's.
     */
    newestFirst?: boolean;
  } = {},
): Promise<EnsureResult> {
  const maxNew = opts.maxNew ?? MAX_NEW;
  const write = opts.write ?? true;
  const today = opts.today ?? israelToday();
  const since = shiftDate(today, -BACKFILL_DAYS);

  const failed = { tests: !!opts.testsUnread, nights: false };
  const [testsBy, listRes, existingRes, nightsBy] = await Promise.all([
    opts.tests ? Promise.resolve({ [athleteId]: opts.tests }) : loadTestsFor(supabase, [athleteId], () => { failed.tests = true; }),
    readAll<LightAct>((from, to) => supabase
      .from('athlete_activities')
      .select(LIGHT_COLUMNS)
      .eq('athlete_id', athleteId)
      .gte('start_time', `${since}T00:00:00Z`)
      .order('start_time', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)),
    readAll<any>((from, to) => supabase
      .from(ACTIVITY_LOADS_TABLE)
      .select('activity_id, source, basis_test_date, formula_version, threshold_sec')
      .eq('athlete_id', athleteId)
      .order('activity_id', { ascending: true })
      .range(from, to)),
    readNights(supabase, [athleteId], shiftDate(since, -RHR_DAYS), () => { failed.nights = true; }),
  ]);
  if (existingRes.error) {
    if (isMissingTable(existingRes.error)) return { rows: [], pending: 0, wrote: 0, stored: false };
    throw new LoadReadError('activity_loads read', existingRes.error);
  }
  if (listRes.error) throw new LoadReadError('activity list for loads', listRes.error);

  const tests = testsBy[athleteId] || [];
  const existing = new Map<string, any>(existingRes.data.map((r: any) => [String(r.activity_id), r]));
  if (failed.tests) {
    return { rows: [], pending: listRes.data.filter((a) => !existing.has(String(a.id))).length, wrote: 0, stored: true, unread: true };
  }
  const maxHr = maxHrNow(listRes.data, today);
  const nights = nightsBy.get(athleteId) || [];
  const hrBasis = maxHr != null && nights.some(n => Number(n.resting_hr) > 0);
  const averaged = listRes.data.filter(a => existing.get(String(a.id))?.source === 'pace_avg').map(a => String(a.id));
  const withLaps = averaged.length ? await lapsArrived(supabase, averaged) : new Set<string>();
  const twins = twinIds(listRes.data as TwinCandidate[]);
  const todo = listRes.data.filter((a) => {
    const row = existing.get(String(a.id));
    if (!row) return true;
    // A twin stored with a load (priced before it was recognised) is priced again as none.
    if (twins.has(String(a.id))) return row.source !== 'not_run';
    return isStale(row, expectedBasis(a, tests), hrBasis && Number(a.average_hr) > 0, withLaps.has(String(a.id)));
  });
  // Without the mornings a run with no test on its day waits, and does not take the place of those that can be priced.
  const ready = failed.nights ? todo.filter((a) => !isRunType(a.activity_type) || expectedBasis(a, tests)) : todo;
  const batch = opts.newestFirst ? ready.slice(Math.max(0, ready.length - maxNew)) : ready.slice(0, maxNew);

  const rows: ActivityLoadRow[] = [];
  let unread = failed.nights;
  for (let i = 0; i < batch.length; i += PAGE) {
    const ids = batch.slice(i, i + PAGE).map(a => a.id);
    const { data, error } = await withRetry(() => supabase.from('athlete_activities').select(HEAVY_COLUMNS).in('id', ids));
    if (error) {
      console.error('activity laps for loads failed:', errorCode(error));
      unread = true;
      break;
    }
    const priced = priceAll(athleteId, (data || []) as any[], { tests, nights, maxHr, twins });
    rows.push(...(failed.nights ? priced.filter((r) => r.source !== 'none') : priced));
  }

  let wrote = 0;
  if (write && rows.length) {
    for (let i = 0; i < rows.length; i += PAGE) {
      const chunk = rows.slice(i, i + PAGE);
      const { error } = await supabase.from(ACTIVITY_LOADS_TABLE).upsert(chunk.map(toStoredRow), { onConflict: 'activity_id' });
      if (error) {
        console.error('activity_loads upsert failed:', errorCode(error));
        break;
      }
      wrote += chunk.length;
    }
  }
  return { rows, pending: todo.length - rows.length, wrote, stored: true, ...(unread ? { unread: true as const } : {}) };
}

/** Day rows for the PMC: one per activity. */
export interface DailyRow {
  athleteId: string;
  activityId: string;
  date: string;
  load: number | null;
  source: LoadSource;
}

const toDaily = (r: ActivityLoadRow): DailyRow => ({
  athleteId: r.athleteId, activityId: r.activityId, date: r.date, load: r.load, source: r.source,
});

/**
 * Without migration 142: price the last `FALLBACK_DAYS` in memory, from the laps and
 * splits columns only (never activity_streams), and write nothing.
 */
async function computeInMemory(supabase: Db, athleteIds: string[], since: string, today: string): Promise<ActivityLoadRow[]> {
  const from = since > shiftDate(today, -FALLBACK_DAYS) ? since : shiftDate(today, -FALLBACK_DAYS);
  const [testsBy, nightsBy, actsRes] = await Promise.all([
    loadTestsFor(supabase, athleteIds),
    readNights(supabase, athleteIds, shiftDate(from, -RHR_DAYS)),
    readAll<any>((a, b) => supabase
      .from('athlete_activities')
      .select(`athlete_id, ${HEAVY_COLUMNS}`)
      .in('athlete_id', athleteIds)
      .gte('start_time', `${from}T00:00:00Z`)
      .order('start_time', { ascending: true })
      .order('id', { ascending: true })
      .range(a, b), PAGE),
  ]);
  if (actsRes.error) throw new LoadReadError('activities for in-memory loads', actsRes.error);
  const out: ActivityLoadRow[] = [];
  for (const id of athleteIds) {
    const acts = actsRes.data.filter((a: any) => a.athlete_id === id);
    out.push(...priceAll(id, acts, { tests: testsBy[id] || [], nights: nightsBy.get(id) || [], maxHr: maxHrNow(acts, today), twins: twinIds(acts) }));
  }
  return out;
}

/**
 * The per-activity loads of `athleteIds` since `since`, for the PMC. Stored rows when
 * migration 142 is there, else computed in memory over FALLBACK_DAYS (nothing written).
 */
export async function loadDailyRows(
  supabase: Db,
  athleteIds: string[],
  since: string,
  opts: { today?: string } = {},
): Promise<{ rows: DailyRow[]; stored: boolean }> {
  if (!athleteIds.length) return { rows: [], stored: true };
  const today = opts.today ?? israelToday();
  if (await hasActivityLoadsTable(supabase)) {
    const { data, error } = await readAll<any>((from, to) => supabase
      .from(ACTIVITY_LOADS_TABLE)
      .select('athlete_id, activity_id, activity_date, load, source')
      .in('athlete_id', athleteIds)
      .gte('activity_date', since)
      .order('activity_date', { ascending: true })
      .order('activity_id', { ascending: true })
      .range(from, to));
    if (!error) {
      return {
        stored: true,
        rows: data.map((r: any) => ({
          athleteId: String(r.athlete_id),
          activityId: String(r.activity_id),
          date: String(r.activity_date).slice(0, 10),
          load: r.load == null ? null : Number(r.load),
          source: r.source as LoadSource,
        })),
      };
    }
    // The table is there and the read kept failing: an error, never the in-memory numbers
    // (which would differ, and differ from the next refresh).
    if (!isMissingTable(error)) throw new LoadReadError('activity_loads read', error);
  }
  return { rows: (await computeInMemory(supabase, athleteIds, since, today)).map(toDaily), stored: false };
}

/**
 * One athlete's loads for a screen: price what is missing (stored unless `write` is off),
 * then read. A row priced by this call overrides the stored one, so view-as, a failed
 * upsert and the in-memory path all show the same numbers.
 */
export async function athleteLoads(
  supabase: Db,
  athleteId: string,
  opts: {
    since: string; write: boolean; today?: string;
    /**
     * Price EVERY run in memory and read nothing stored (the admin data-coverage check): the
     * numbers the trainee's next open settles on, with nothing written and nothing left
     * pending. Implies no write.
     */
    inMemory?: boolean;
  },
): Promise<{ rows: DailyRow[]; tests: TestPoint[]; stored: boolean; pending: number; /** The tests were not read: `tests: []` is then not "no test". */ testsUnread?: true }> {
  const today = opts.today ?? israelToday();
  // The tests and the migration-142 probe depend on nothing: asked together, one round trip
  // instead of two (R16 launch path, launchPathRoundTrips.test.ts).
  let testsUnread = false;
  const [testsBy, hasTable] = await Promise.all([
    loadTestsFor(supabase, [athleteId], () => { testsUnread = true; }),
    opts.inMemory ? Promise.resolve(false) : hasActivityLoadsTable(supabase),
  ]);
  const tests = testsBy[athleteId] || [];
  const unread = testsUnread ? { testsUnread: true as const } : {};
  if (hasTable) {
    // The stored day rows are read alongside the pricing, not after it: every row this call
    // prices (and upserts) overrides its stored copy below by activity id, and the upsert
    // touches no other row, so the merge is the same whether the read lands before the write
    // or after it. Awaited only after the pricing, so a pricing error still wins.
    const dailyP = loadDailyRows(supabase, [athleteId], opts.since, { today });
    dailyP.catch(() => { /* awaited below */ });
    // A long history is priced in rounds (MAX_NEW each, oldest first) until nothing is
    // left, so the first open of a 380-run trainee is not read off its oldest 300 runs.
    // Under view-as nothing is stored, so one round prices the same rows each time:
    // the leftovers then stay `pending` and the screen says it is still computing.
    const priced: ActivityLoadRow[] = [];
    // The ids whose stored row this call replaced: the upsert goes in order and stops at its
    // first error, so they are the first `wrote` rows of each round.
    const written = new Set<string>();
    let ensured = await ensureActivityLoads(supabase, athleteId, { write: opts.write, today, tests, testsUnread });
    priced.push(...ensured.rows);
    for (const r of ensured.rows.slice(0, ensured.wrote)) written.add(r.activityId);
    for (let round = 1; opts.write && ensured.pending > 0 && ensured.wrote > 0 && round < SCREEN_ROUNDS; round += 1) {
      ensured = await ensureActivityLoads(supabase, athleteId, { write: true, today, tests, testsUnread });
      priced.push(...ensured.rows);
      for (const r of ensured.rows.slice(0, ensured.wrote)) written.add(r.activityId);
    }
    const { rows, stored } = await dailyP;
    if (stored) {
      const fresh = new Map(priced.filter(r => r.date >= opts.since).map(r => [r.activityId, toDaily(r)]));
      // A written row is gone from what a read after the write returns unless it is fresh (its
      // new date is before `since`), so the read made before the write drops it too.
      const merged = rows.filter(r => !fresh.has(r.activityId) && !written.has(r.activityId)).concat([...fresh.values()]);
      merged.sort((a, b) => a.date.localeCompare(b.date));
      return { rows: merged, tests, stored: true, pending: ensured.pending, ...unread };
    }
    return { rows, tests, stored: false, pending: 0, ...unread };
  }
  const rows = (await computeInMemory(supabase, [athleteId], opts.since, today)).map(toDaily);
  return { rows, tests, stored: false, pending: 0, ...unread };
}

export interface SweepResult {
  skipped?: 'no_table';
  athletes: number;
  priced: number;
  pending: number;
  timedOut: boolean;
}

/**
 * The nightly step: price every trainee's missing loads, so the coach's board is complete
 * for trainees who never open the app. Bounded by `budgetMs`; a failure on one athlete is
 * logged and skipped.
 */
export async function sweepActivityLoads(
  supabase: Db,
  opts: { athletes: string[]; budgetMs: number; now?: () => number },
): Promise<SweepResult> {
  const now = opts.now ?? Date.now;
  const result: SweepResult = { athletes: 0, priced: 0, pending: 0, timedOut: false };
  if (!(await hasActivityLoadsTable(supabase))) return { ...result, skipped: 'no_table' };
  const start = now();
  for (const id of opts.athletes) {
    if (now() - start >= opts.budgetMs) {
      result.timedOut = true;
      break;
    }
    try {
      // Until this athlete is settled or the budget is spent — a heavy history used to
      // stop at one call's MAX_NEW and leave its newest runs for tomorrow night.
      let r = await ensureActivityLoads(supabase, id, { write: true });
      result.priced += r.wrote;
      while (r.pending > 0 && r.wrote > 0 && now() - start < opts.budgetMs) {
        r = await ensureActivityLoads(supabase, id, { write: true });
        result.priced += r.wrote;
      }
      result.athletes += 1;
      result.pending += r.pending;
      if (r.pending > 0) result.timedOut = now() - start >= opts.budgetMs;
    } catch (err) {
      console.error('activity load sweep failed for', id, errorCode(err));
    }
  }
  return result;
}

// ── Planned load (E2) ──────────────────────────────────────────────────────────────────

/**
 * The planned load of each of the given plan weeks (and of each day), over the trainee's
 * OWN plan row when there is one, else the club plan in the variant of their group on each day
 * (lib/plans/scope.ts — never another trainee's week). Priced at threshold `T`: the test
 * valid today, as the paces are. A club week's steps are in a squad lane's paces, so they
 * are restated to the trainee's first (lib/academy/plan-basis.ts, the week board's rule); packs
 * that are not clear or not read leave such a week out.
 * Optional sessions ("ערב - אופציה") are not counted. A race that staff wrote is counted on its day, not the workout under it (plans/race-days.ts).
 */
export async function plannedLoads(
  supabase: Db,
  athleteId: string,
  weekStarts: string[],
  T: number | null,
  /** The plan, whose week it is, or the packs its paces go by could not be read: an empty answer is then not "no plan". */
  onUnread?: () => void,
): Promise<{ byWeek: Record<string, number>; byDate: Record<string, number> }> {
  const byWeek: Record<string, number> = {};
  const byDate: Record<string, number> = {};
  if (!T || !weekStarts.length) return { byWeek, byDate };
  const [athRes, plansRes, packs, moves, youth, outside] = await Promise.all([
    supabase.from('athletes').select('id, is_academy, group_id').eq('id', athleteId).maybeSingle(),
    supabase
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, status, athlete_id, created_at')
      .eq('coach_id', COACH_ID)
      .or(planRowsFilter(athleteId))
      .in('week_start_date', weekStarts)
      .order('created_at', { ascending: true }),
    loadShownPacks(supabase as never),
    loadPackMoves(supabase as never, [athleteId]),
    youthAthleteIds(supabase as never),
    planOutsideFrom(supabase as never, [athleteId]),
  ]);
  if (isTransient(plansRes.error) || isTransient(athRes.error) || (youth.failed && weekStarts.some(clubWeekRuleOn)) || moves.error) onUnread?.();
  if (plansRes.error || !plansRes.data) return { byWeek, byDate };
  const me = athRes.data as { id: string; is_academy?: boolean | null; group_id?: string | null } | null;
  const who = { id: athleteId, group_id: me?.group_id };
  const laneOn = (date: string) => packs.versionOf(moves.groupOn(who, date));
  // The club's week is not an academy trainee's with no group, nor a youth's: with no week of their own, no load is planned.
  // The youth list or the packs of that week unread: nobody knows whose it is, so no load is planned from the club's week.
  // In a week before the rule it does not hang on the youth list; on the packs it does, for whose paces it is in.
  const noClub = moves.error ? () => true : youth.failed ? (id: string, week: string) => clubWeekRuleOn(week) || isPlanOutside(outside, id, week) : noClubWeekFor(me ? [me] : [], moves.rows, youth, { outside });

  // A week that was taken back or never sent is not planned (given-plan.ts); one that could not be read throws.
  const given = await plansForRunner(supabase as never, (plansRes.data as any[])
    .filter(p => !isManualPlan(p) && (p.athlete_id || !noClub(athleteId, String(p.week_start_date).slice(0, 10)))), athleteId, me?.group_id ?? null);

  const races = staffRaces((plansRes.data as any[]).filter(p => p.athlete_id === athleteId).reverse());

  for (const weekStart of weekStarts) {
    const race = races.get(raceKey(athleteId, weekStart));
    const plan = pickPlan(given.filter(p => String(p.week_start_date).slice(0, 10) === weekStart), athleteId);
    if (!plan && !race) continue;
    // The club's week: each day by the pack of that day, as the runs are graded. Moved in the middle of it: both packs' days.
    const laneOf = (w: ParsedWorkout) => laneOn(plan!.athlete_id ? weekStart : shiftDate(weekStart, w.dayOfWeek));
    const parts = !plan ? [] : [...new Set([0, 1, 2, 3, 4, 5, 6].map((d) => laneOn(shiftDate(weekStart, plan.athlete_id ? 0 : d))))].map((lane) => {
      const workouts: ParsedWorkout[] = extractWorkouts(plan.parsed_workouts, lane);
      const { scale, packsUnclear } = planPaceBasis({
        planAthleteId: plan.athlete_id, parsedWorkouts: plan.parsed_workouts,
        lane, laneRefs: athRes.error ? null : packs.refs, thresholdSec: T,
      });
      return { workouts: workouts.filter((w) => laneOf(w) === lane && !race?.days.has(w.dayOfWeek)), scale, packsUnclear, opts: restateOptions(planEstimateOptions(workouts), scale) };
    });
    // Nobody knows whose paces the club's week is in: no ⚡ rather than one priced by another pack's.
    if (parts.some((p) => p.packsUnclear)) { if (packs.unread) onUnread?.(); continue; }
    if (race) {
      // Written for this runner: at the paces it says.
      const workouts = raceIn(race, laneOn(weekStart));
      parts.push({ workouts, scale: 1, packsUnclear: undefined, opts: restateOptions(planEstimateOptions(workouts), 1) });
    }
    let week = 0;
    for (const { workouts, scale, opts } of parts) for (const w of workouts) {
      if (w.optional) continue;
      const load = plannedLoad(restateSteps(w.steps, scale), T, opts);
      if (!(load > 0)) continue;
      const date = shiftDate(weekStart, w.dayOfWeek);
      byDate[date] = (byDate[date] ?? 0) + load;
      week += load;
    }
    if (week > 0) byWeek[weekStart] = week;
  }
  return { byWeek, byDate };
}

/** The trainee's target race date from the characterization call, through their candidate row. */
export async function loadRaceDate(supabase: Db, athleteId: string): Promise<string | null> {
  try {
    const { data: cands, error } = await supabase.from('academy_candidates').select('id').eq('athlete_id', athleteId);
    if (error || !cands?.length) return null;
    const { data: rows, error: cErr } = await supabase
      .from('academy_characterizations')
      .select('target_race_date')
      .in('candidate_id', (cands as any[]).map(c => c.id));
    if (cErr || !rows?.length) return null;
    const dates = (rows as any[]).map(r => r.target_race_date).filter(Boolean).map((d: string) => String(d).slice(0, 10)).sort();
    return dates.length ? dates[dates.length - 1] : null;
  } catch {
    return null;
  }
}

// ── One activity's ⚡ (5ב, and the ⚡ row of screen 5) ──────────────────────────────────

export const ACTIVITY_LOAD_COLUMNS = 'id, athlete_id, start_time, activity_type, distance, duration, moving_duration, average_hr, max_hr, laps, splits';

/**
 * One activity priced with its parts, from the same tests and mornings
 * `ensureActivityLoads` reads, so the sheet and the stored row agree — and the stored
 * row kept in step with what the sheet shows (unless `write` is off: view-as). A price that
 * lacks a test or a heart rate because the read failed is shown and never stored.
 */
export async function activityLoadBreakdown(
  supabase: Db,
  athleteId: string,
  act: LoadActivity & { id: string },
  opts: { write: boolean; today?: string; tests?: TestPoint[]; testsUnread?: boolean },
): Promise<ActivityBreakdown> {
  const date = activityLocalDateStr(act.start_time);
  const today = opts.today ?? israelToday();
  let testsUnread = !!opts.testsUnread;
  const [tests, nightsRes, historyRes] = await Promise.all([
    opts.tests ? Promise.resolve(opts.tests) : loadTestsFor(supabase, [athleteId], () => { testsUnread = true; }).then(t => t[athleteId] || []),
    supabase
      .from('athlete_wellness')
      .select('date, resting_hr')
      .eq('athlete_id', athleteId)
      .gte('date', shiftDate(today, -BACKFILL_DAYS - 30))
      .order('date', { ascending: true }),
    supabase
      .from('athlete_activities')
      .select('start_time, activity_type, max_hr')
      .eq('athlete_id', athleteId)
      .gte('start_time', `${shiftDate(today, -MAX_HR_DAYS)}T00:00:00Z`),
  ]);
  const nights = ((nightsRes.error ? [] : nightsRes.data) || []).map((n: any) => ({ date: String(n.date).slice(0, 10), resting_hr: n.resting_hr ?? null }));
  const history = ((historyRes.error ? [] : historyRes.data) || []) as any[];
  const breakdown = activityBreakdown(act, { tests, rhr: rhrOn(nights, date), maxHr: maxHrNow(history, today) });

  const unsure = testsUnread || (breakdown.source === 'none' && (isTransient(nightsRes.error) || isTransient(historyRes.error)));
  if (opts.write && !unsure && (await hasActivityLoadsTable(supabase))) {
    const { error } = await supabase.from(ACTIVITY_LOADS_TABLE).upsert({
      activity_id: act.id,
      athlete_id: athleteId,
      activity_date: date,
      load: breakdown.load,
      source: breakdown.source,
      threshold_sec: breakdown.thresholdSec,
      basis_test_date: breakdown.basisTestDate,
      formula_version: LOAD_VERSION,
      computed_at: new Date().toISOString(),
    }, { onConflict: 'activity_id' });
    if (error) console.error('activity_loads upsert failed:', errorCode(error));
  }
  return breakdown;
}
