import { randomInt } from 'node:crypto';
import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { withCronLock, type LockDb } from '@/lib/cron/lock';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { PR_BUCKETS, type RunActivityRow } from './pr-buckets';
import type { LapLike } from './best-segment';
import type { PrOverride } from './overrides';
import { UNDEFINED_TABLE } from './overrides-store';
import { readAllPrExclusions } from './exclusions-store';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { clubHiddenIds } from '@/lib/youth/world';
import { recordBreaks, realBreaks } from './record-history';
import { postClubRecordCards } from '@/lib/records/club-record-card-server';
import { computeClubRecords, type ClubRecordAthlete, type ClubRecordBucket } from './club-records';

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * Computing the club records table, and keeping the answer.
 *
 * ── WHY IT IS SNAPSHOTTED AND NOT COMPUTED PER VIEW ─────────────────────────
 * A record is the fastest of every qualifying run the club has ever stored. On
 * the measured history that is ~28,800 runs across two dozen athletes — thirty
 * paged reads plus a laps read of a few megabytes — because a personal best is
 * exactly the thing you cannot answer from a recent window. That is fine once an
 * hour and absurd on every page view, and the table changes at most when somebody
 * finishes a race.
 *
 * So the computed table is stored in `app_settings` under one key and served from
 * there, recomputed when it is older than `TTL_MS`. `app_settings` rather than a
 * table of its own because it needs no migration — the migrations here are pasted
 * into the SQL editor by hand, and a feature that cannot ship until someone does
 * that is a feature that stays unshipped (the same call, for the same reason, as
 * lib/garmin/history-schedule.ts). Nothing here is a source of truth either: the
 * snapshot is derived from `athlete_activities` and `athlete_pr_overrides`, so
 * losing it costs one recomputation.
 *
 * A STALE SNAPSHOT IS SERVED IF A RECOMPUTE FAILS. The records of a running club
 * are not time-sensitive to the minute, and a table that is six hours old is
 * strictly better than an error page.
 *
 * With `club_records_serve_old` (off) nobody waits for the recompute: see refreshBehind.
 */

/** `app_settings.key` holding the computed table. */
export const CLUB_RECORDS_KEY = 'club_records';

/** How old a snapshot may be before a reader triggers a recompute. */
export const TTL_MS = 6 * 60 * 60 * 1000;

/** Past this a reader waits for the recompute, also with `club_records_serve_old`: a table nobody asked for in a day may name who has left. */
export const SERVE_OLD_MS = 24 * 60 * 60 * 1000;

/** Pages of the club's history at a time, in each of the two walks (runs, laps). Eight each, on several servers at once, was too much for the database. */
const WALK_PAGES = 3;

/** Longer than a request may take (60 s); a server that was stopped in the middle gives the turn back by then. */
const REFRESH_LEASE_SEC = 120;

/**
 * How old it must be before a `refresh=1` is honoured.
 *
 * An athlete who has just entered a race time wants to see themselves in the
 * table now, which is what the flag is for. The floor is what stops a reload
 * button from turning a thirty-query walk into a denial of service on the club's
 * own database — no staff gate needed, since below the floor the request is
 * simply answered from the snapshot it would have produced anyway.
 */
export const REFRESH_FLOOR_MS = 2 * 60 * 1000;

export interface ClubRecordsSnapshot {
  computedAt: string;
  buckets: ClubRecordBucket[];
  /** Athletes considered — surfaced so the page can say what "the club" meant. */
  athleteCount: number;
  /**
   * bucket key → athlete id → that athlete's real record breaks (record-history,
   * same bucketEffort), for the שיאים tab's club record history and progress chart.
   * Optional: a snapshot written before this field existed has none until it recomputes.
   * Unfiltered — never serve it raw; lib/records/board.ts filters opt-out / hidden pace.
   */
  breaks?: Record<string, Record<string, ClubSnapshotBreak[]>>;
}

export interface ClubSnapshotBreak { date: string; seconds: number; activityId: string | null; activityName: string | null }

/** The stored snapshot, or null when absent/unparseable. */
export async function readClubRecords(supabase: SupabaseServer): Promise<ClubRecordsSnapshot | null> {
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', CLUB_RECORDS_KEY)
    .maybeSingle();
  if (!data?.value) return null;
  try {
    const parsed = JSON.parse(data.value);
    return parsed && Array.isArray(parsed.buckets) ? (parsed as ClubRecordsSnapshot) : null;
  } catch {
    return null;
  }
}

async function writeClubRecords(supabase: SupabaseServer, snapshot: ClubRecordsSnapshot): Promise<void> {
  const { error } = await supabase
    .from('app_settings')
    .upsert(
      { key: CLUB_RECORDS_KEY, value: JSON.stringify(snapshot), updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
  if (error) throw error;
}

export function isStale(snapshot: ClubRecordsSnapshot | null, now = Date.now()): boolean {
  if (!snapshot) return true;
  const at = Date.parse(snapshot.computedAt);
  return !Number.isFinite(at) || now - at > TTL_MS;
}

export function refreshAllowed(snapshot: ClubRecordsSnapshot | null, now = Date.now()): boolean {
  if (!snapshot) return true;
  const at = Date.parse(snapshot.computedAt);
  return !Number.isFinite(at) || now - at > REFRESH_FLOOR_MS;
}

interface RunRow extends RunActivityRow {
  athlete_id: string;
}

/**
 * Read the club's history and compute the table. Expensive on purpose — the
 * callers above decide how often this is allowed to happen.
 *
 * The laps read is club-wide rather than per athlete (which is what
 * attach-laps.ts does for one profile) and narrowed the same way: only rows long
 * enough to contain the smallest bucket, only rows that actually have laps
 * stored. Best-effort for the same reason too — without laps the bests fall back
 * to whole-activity times, which is what the profile showed before segments
 * existed, so a failing laps read costs accuracy and not the page.
 */
export async function computeClubRecordsSnapshot(supabase: SupabaseServer): Promise<ClubRecordsSnapshot> {
  // The roster and the test-account ids are independent reads: together, not one after
  // the other (task 309). The same for the runs + laps pair and the overrides +
  // exclusions pair below — three round trips off every recompute.
  // Test accounts + U21 youth (migration 414) never enter the shared club records.
  const testRead = clubHiddenIds(supabase as never, testAccountIds(supabase as never));
  testRead.catch(() => {});
  const { data: athleteRows, error: athError } = await supabase
    .from('athletes')
    .select('id, name, group_id, gender')
    .eq('coach_id', COACH_ID)
    .eq('status', 'active');
  if (athError) throw athError;

  // Test accounts (migration 201) never hold a club record. The snapshot is shared
  // by every viewer, so it can't be viewer-scoped: excluded for everyone, staff
  // included. Fails open (no column → nobody excluded).
  const testIds = await testRead;
  const athletes: ClubRecordAthlete[] = ((athleteRows || []) as Array<{ id: string; name: string; group_id: string | null; gender: 'male' | 'female' | null }>)
    .filter((a) => !testIds.has(a.id)).map((a) => ({
    id: a.id,
    name: a.name,
    groupId: a.group_id ?? null,
    gender: a.gender ?? null,
  }));
  const ids = athletes.map((a) => a.id);
  if (ids.length === 0) {
    return { computedAt: new Date().toISOString(), buckets: computeClubRecords({ athletes: [], runsByAthlete: new Map(), overridesByAthlete: new Map() }), athleteCount: 0 };
  }

  const smallestBucket = Math.min(...PR_BUCKETS.map((b) => b.meters));
  // Best-effort, so it settles to null instead of rejecting (handled where it is read).
  const lapsRead = fetchAllRows<{ id: string; laps: LapLike[] | null }>((from, to) =>
    supabase
      .from('athlete_activities')
      .select('id, laps')
      .in('athlete_id', ids)
      .gte('distance', smallestBucket)
      .not('laps', 'is', null)
      .order('id')
      .range(from, to),
    WALK_PAGES,
  ).then((rows) => ({ rows, err: null as unknown }), (err: unknown) => ({ rows: null, err }));
  // The overrides + exclusions depend on the ids only, so they go out with the runs too.
  // A PostgREST builder is lazy (it runs on then): Promise.resolve starts it now.
  const exclusionsRead = readAllPrExclusions(supabase);
  exclusionsRead.catch(() => {});
  const overridesRead = Promise.resolve(supabase
    .from('athlete_pr_overrides')
    .select('athlete_id, bucket_key, seconds, achieved_on, note, hidden')
    .in('athlete_id', ids));
  overridesRead.catch(() => {});
  // Paged: an unpaginated select stops at PostgREST's 1000-row ceiling without
  // saying so, and here that would silently drop most of the club's history.
  // Ordered by id so the pages are a stable partition rather than two requests
  // disagreeing about where the boundary was — see lib/supabase/paginate.ts.
  const runs = await fetchAllRows<RunRow>((from, to) =>
    supabase
      .from('athlete_activities')
      .select('athlete_id, id, activity_name, activity_type, start_time, distance, duration')
      .in('athlete_id', ids)
      .order('id')
      .range(from, to),
    WALK_PAGES,
  );

  const runsByAthlete = new Map<string, RunActivityRow[]>();
  for (const run of runs) {
    const list = runsByAthlete.get(run.athlete_id);
    if (list) list.push(run);
    else runsByAthlete.set(run.athlete_id, [run]);
  }

  try {
    const laps = await lapsRead;
    if (laps.err) throw laps.err;
    const lapRows = laps.rows!;
    const lapsById = new Map<string, LapLike[]>();
    for (const row of lapRows) {
      if (Array.isArray(row.laps) && row.laps.length > 0) lapsById.set(row.id, row.laps);
    }
    if (lapsById.size > 0) {
      for (const [athleteId, list] of runsByAthlete) {
        runsByAthlete.set(
          athleteId,
          list.map((r) => (r.id && lapsById.has(r.id) ? { ...r, laps: lapsById.get(r.id) } : r)),
        );
      }
    }
  } catch (err) {
    console.warn('Club records: segments unavailable (laps not loaded):', err);
  }

  const overridesByAthlete = new Map<string, PrOverride[]>();
  const { data: overrideRows, error: ovError } = await overridesRead;
  // 42P01: migration 104 not pasted in yet. Same tolerance as the profile read —
  // an absent table means "nobody has stated a record", not a broken page.
  if (ovError && (ovError as { code?: string }).code !== UNDEFINED_TABLE) throw ovError;
  type OverrideRow = { athlete_id: string; bucket_key: string; seconds: number; achieved_on: string | null; note: string | null; hidden: boolean | null };
  for (const row of (overrideRows || []) as OverrideRow[]) {
    const list = overridesByAthlete.get(row.athlete_id) || [];
    list.push({
      bucketKey: row.bucket_key,
      seconds: row.seconds,
      achievedOn: row.achieved_on,
      note: row.note,
      hidden: !!row.hidden,
    });
    overridesByAthlete.set(row.athlete_id, list);
  }

  const exclusionsByAthlete = await exclusionsRead;
  const breaks: Record<string, Record<string, ClubSnapshotBreak[]>> = {};
  for (const b of PR_BUCKETS) {
    breaks[b.key] = {};
    for (const [athleteId, list] of runsByAthlete) {
      const real = realBreaks(recordBreaks(list, b.key, exclusionsByAthlete?.get(athleteId)));
      if (real.length) breaks[b.key][athleteId] = real.map((r) => ({ date: r.date, seconds: r.seconds, activityId: r.activityId, activityName: r.activityName }));
    }
  }

  return {
    computedAt: new Date().toISOString(),
    buckets: computeClubRecords({ athletes, runsByAthlete, overridesByAthlete, exclusionsByAthlete }),
    athleteCount: athletes.length,
    breaks,
  };
}

/**
 * Make the next read recompute. For a change that moves someone's record (a run
 * taken out of the records): recomputing here would read the whole club's history
 * inside a tap, so the snapshot is only dated back past its TTL — one cheap write —
 * and the next board or PR-badge read rebuilds it. `isStale` alone triggers that,
 * so the refresh floor doesn't hold it back.
 *
 * The date is a random moment of 1970-01-01, not always the same one: it also names the snapshot a
 * recompute replaces (recomputeOnce), and on another server a second change must not look like the first.
 */
export async function markClubRecordsStale(supabase: SupabaseServer): Promise<void> {
  const stored = await readClubRecords(supabase);
  if (!stored) return;
  await writeClubRecords(supabase, { ...stored, computedAt: new Date(randomInt(1, 86_400_000)).toISOString() });
  running = null;
}

/**
 * One recompute at a time per snapshot it replaces. The stored table goes stale for everybody at the same
 * moment, and the page asks for it from several routes at once: each of them used to read the club's whole
 * history on its own, side by side. Whoever comes while one is running gets that one's answer. Not after a
 * change that must show (markClubRecordsStale, `refresh`): one that began before it does not know about it.
 */
let running: { replaces: string | null; result: Promise<ClubRecordsSnapshot> } | null = null;

async function recompute(supabase: SupabaseServer, stored: ClubRecordsSnapshot | null): Promise<ClubRecordsSnapshot> {
  const fresh = await computeClubRecordsSnapshot(supabase);
  await writeClubRecords(supabase, fresh);
  // A record that fell since the last snapshot gets the club its feed card (שיאים, shot 11).
  await postClubRecordCards(supabase, stored?.buckets ?? null, fresh.buckets);
  return fresh;
}

function recomputeOnce(supabase: SupabaseServer, stored: ClubRecordsSnapshot | null): Promise<ClubRecordsSnapshot> {
  const replaces = stored?.computedAt ?? null;
  if (running && running.replaces === replaces) return running.result;
  const result = recompute(supabase, stored);
  const mine = { replaces, result };
  running = mine;
  const done = () => { if (running === mine) running = null; };
  result.then(done, done);
  return result;
}

/** Only too old: not marked by a change that must show at once (markClubRecordsStale dates it to 1970), and not older than a day. */
export function mayServeOld(snapshot: ClubRecordsSnapshot, now = Date.now()): boolean {
  return now - Date.parse(snapshot.computedAt) <= SERVE_OLD_MS;
}

let refreshing = false;

/**
 * Recompute after the answer has gone out, on one server at a time (the lease of lib/cron/lock). Whoever gets the turn looks again:
 * the table may be new by now. And before it is stored: a table that was marked or replaced meanwhile stays, because this
 * walk may have begun before that change. Never throws; when it fails, the next reader starts it again.
 */
function refreshBehind(supabase: SupabaseServer, seen: ClubRecordsSnapshot): void {
  if (refreshing) return;
  refreshing = true;
  const unchanged = async () => (await readClubRecords(supabase))?.computedAt === seen.computedAt;
  const job = async () => {
    try {
      await withCronLock('club-records', REFRESH_LEASE_SEC, async () => {
        if (!(await unchanged())) return;
        const fresh = await computeClubRecordsSnapshot(supabase);
        if (!(await unchanged())) return;
        await writeClubRecords(supabase, fresh);
        await postClubRecordCards(supabase, seen.buckets, fresh.buckets);
      }, { db: supabase as unknown as LockDb });
    } catch (err) {
      console.error('Club records: the refresh after the answer failed:', err);
    } finally {
      refreshing = false;
    }
  };
  try { after(job); } catch { void job(); } // outside a request there is no "after"
}

/**
 * The table, recomputing only when the snapshot is stale (or the caller asked and
 * the floor allows it). Returns the stale snapshot if a recompute throws.
 */
export async function getClubRecords(
  supabase: SupabaseServer,
  /** `readOnly`: serve a stale snapshot as it is — an admin viewing as somebody writes nothing. */
  opts: { refresh?: boolean; readOnly?: boolean } = {},
): Promise<{ snapshot: ClubRecordsSnapshot; recomputed: boolean }> {
  const stored = await readClubRecords(supabase);
  const wants = isStale(stored) || (opts.refresh === true && refreshAllowed(stored));
  if (!wants && stored) return { snapshot: stored, recomputed: false };
  if (opts.readOnly && stored) return { snapshot: stored, recomputed: false };
  if (stored && !opts.refresh && mayServeOld(stored) && (await clubSwitchOn('club_records_serve_old', supabase))) {
    refreshBehind(supabase, stored);
    return { snapshot: stored, recomputed: false };
  }

  try {
    if (opts.readOnly) return { snapshot: await computeClubRecordsSnapshot(supabase), recomputed: true };
    const snapshot = await (opts.refresh ? recompute(supabase, stored) : recomputeOnce(supabase, stored));
    return { snapshot, recomputed: true };
  } catch (err) {
    if (stored) {
      console.error('Club records recompute failed; serving stale snapshot:', err);
      return { snapshot: stored, recomputed: false };
    }
    throw err;
  }
}
