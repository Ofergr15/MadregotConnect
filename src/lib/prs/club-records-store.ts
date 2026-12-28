import { randomInt } from 'node:crypto';
import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { withCronLock, type LockDb } from '@/lib/cron/lock';
import { applyToRecords, baselineOf, HELD_KEY, settleAsks, withoutResults, type HeldBreaks } from '@/lib/result-approval/apply';
import { approvalMode, readDecisions, writeBaseline } from '@/lib/result-approval/store';
import { readRoster } from '@/lib/records/server';
import { officialRecordTimes } from '@/lib/race-results/records';
import { israelToday } from '@/lib/utils';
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
import { errorCode } from '@/lib/errors/swallowed';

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

/** With `club_result_approval` (off) a result that would enter a top 10 is not in here until an admin approved it: lib/result-approval. */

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
  /** Stored only: made with `club_result_approval` on. getClubRecords takes it off, for the routes send the snapshot on. */
  approvals?: true;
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

export async function writeClubRecords(supabase: SupabaseServer, snapshot: ClubRecordsSnapshot | HeldBreaks, key = CLUB_RECORDS_KEY): Promise<void> {
  const { error } = await supabase
    .from('app_settings')
    .upsert(
      { key, value: JSON.stringify(snapshot), updated_at: new Date().toISOString() },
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
  return (await compute(supabase, null)).snapshot;
}

/** A computed table, with what has to be written before it is stored and what is asked after. */
interface Computed { snapshot: ClubRecordsSnapshot; before?: () => Promise<void>; after?: () => Promise<void> }

/** `rule`: under `club_result_approval`, replacing this stored table. The decisions are read first: without them nothing is computed. */
async function compute(supabase: SupabaseServer, rule: { stored: ClubRecordsSnapshot | null } | null): Promise<Computed> {
  const ruleRead = rule ? await Promise.all([readDecisions(supabase, 'records'), readRoster(supabase, israelToday()), officialRecordTimes(supabase as never)]) : null;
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
    return { snapshot: { computedAt: new Date().toISOString(), buckets: computeClubRecords({ athletes: [], runsByAthlete: new Map(), overridesByAthlete: new Map() }), athleteCount: 0, ...(rule ? { approvals: true as const } : {}) } };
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
    console.warn('Club records: segments unavailable (laps not loaded):', errorCode(err));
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
  const input = { athletes, runsByAthlete, overridesByAthlete, exclusionsByAthlete };
  const all = computeClubRecords(input);
  const historyOf = (athleteId: string, list: RunActivityRow[], key: string) => realBreaks(recordBreaks(list, key, exclusionsByAthlete?.get(athleteId)))
    .map((r) => ({ date: r.date, seconds: r.seconds, activityId: r.activityId, activityName: r.activityName }));
  const breaks: Record<string, Record<string, ClubSnapshotBreak[]>> = {};
  for (const b of PR_BUCKETS) {
    breaks[b.key] = {};
    for (const [athleteId, list] of runsByAthlete) {
      const real = historyOf(athleteId, list, b.key);
      if (real.length) breaks[b.key][athleteId] = real;
    }
  }
  const computedAt = new Date().toISOString();
  if (!rule || !ruleRead) return { snapshot: { computedAt, buckets: all, athleteCount: athletes.length, breaks } };

  const [decisions, roster, official] = ruleRead;
  // The table everybody saw until the switch went on is approved as it stood; so is the first one ever, when nothing was decided yet.
  const from = rule.stored ? (rule.stored.approvals ? [] : rule.stored.buckets) : decisions.length ? [] : all;
  const baseline = baselineOf(from, input, decisions, computedAt, official);
  const hidden = new Set(roster.filter((p) => p.optOut || p.hidesPace).map((p) => p.id));
  const under = applyToRecords(all, input, { decisions: [...decisions, ...baseline.decisions], hidden, official });
  // What may not be shown leaves the histories too. The runner's own full one is kept apart, for their own screens.
  const own: HeldBreaks = { computedAt, breaks: {} };
  for (const [key, byAthlete] of under.off) for (const [athleteId, runs] of byAthlete) {
    if (!breaks[key]?.[athleteId]) continue;
    (own.breaks[key] ??= {})[athleteId] = breaks[key][athleteId];
    const left = historyOf(athleteId, (runsByAthlete.get(athleteId) ?? []).filter((x) => !x.id || !runs.has(x.id)), key);
    if (left.length) breaks[key][athleteId] = left; else delete breaks[key][athleteId];
  }
  return {
    snapshot: { computedAt, buckets: under.buckets, athleteCount: athletes.length, breaks, approvals: true },
    before: async () => { await writeBaseline(supabase, baseline.asks); await writeClubRecords(supabase, own, HELD_KEY); },
    after: async () => {
      // The table is stored and right; who is asked about it can wait for the next computation.
      try { await settleAsks(supabase, under.asks, decisions); } catch (err) { console.error('[result-approval] not asked yet:', errorCode(err)); }
    },
  };
}

/** Older than any table that was computed: a random moment of 1970-01-01 (markClubRecordsStale says why it is random). */
const longAgo = () => new Date(randomInt(1, 86_400_000)).toISOString();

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
  await writeClubRecords(supabase, { ...stored, computedAt: longAgo() });
  running = null;
}

/**
 * One recompute at a time per snapshot it replaces. The stored table goes stale for everybody at the same
 * moment, and the page asks for it from several routes at once: each of them used to read the club's whole
 * history on its own, side by side. Whoever comes while one is running gets that one's answer. Not after a
 * change that must show (markClubRecordsStale, `refresh`): one that began before it does not know about it.
 */
let running: { replaces: string | null; result: Promise<ClubRecordsSnapshot> } | null = null;

/** `approvals`: the switch is on. Null cards when it went on or off since the stored table: that is not a record that fell. */
async function recompute(supabase: SupabaseServer, stored: ClubRecordsSnapshot | null, approvals = false): Promise<ClubRecordsSnapshot> {
  let made = await compute(supabase, approvals ? { stored } : null);
  let from = stored;
  if (approvals) {
    // A decision made during the walk is not in it, and would be out of the table until the next one: walk once more.
    const seen = await readClubRecords(supabase);
    if ((seen?.computedAt ?? null) !== (stored?.computedAt ?? null)) { made = await compute(supabase, { stored: seen }); from = seen; }
  }
  await made.before?.();
  // And one made since: this table does not know about it. It is stored as too old, so the next reading computes it again, and
  // without what was turned down meanwhile, because an old table is what readers get when that fails.
  const late = approvals && ((await readClubRecords(supabase))?.computedAt ?? null) !== (from?.computedAt ?? null);
  if (late) made.snapshot = withoutResults(made.snapshot, (await readDecisions(supabase, 'records')).filter((d) => d.status === 'rejected'));
  await writeClubRecords(supabase, late ? { ...made.snapshot, computedAt: longAgo() } : made.snapshot);
  // A record that fell since the last snapshot gets the club its feed card (שיאים, shot 11).
  await postClubRecordCards(supabase, !!stored?.approvals === approvals ? stored?.buckets ?? null : null, made.snapshot.buckets);
  await made.after?.();
  return made.snapshot;
}

function recomputeOnce(supabase: SupabaseServer, stored: ClubRecordsSnapshot | null, approvals = false): Promise<ClubRecordsSnapshot> {
  const replaces = `${stored?.computedAt ?? null} ${approvals}`;
  if (running && running.replaces === replaces) return running.result;
  const result = recompute(supabase, stored, approvals);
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
function refreshBehind(supabase: SupabaseServer, seen: ClubRecordsSnapshot, approvals: boolean): void {
  if (refreshing) return;
  refreshing = true;
  const unchanged = async () => (await readClubRecords(supabase))?.computedAt === seen.computedAt;
  const job = async () => {
    try {
      await withCronLock('club-records', REFRESH_LEASE_SEC, async () => {
        if (!(await unchanged())) return;
        const fresh = await compute(supabase, approvals ? { stored: seen } : null);
        if (!(await unchanged())) return; // before the runners' own part is written: a newer one may be there
        await fresh.before?.();
        // And after it: a decision made meanwhile marks the table too.
        if (!(await unchanged())) return;
        await writeClubRecords(supabase, fresh.snapshot);
        await postClubRecordCards(supabase, seen.buckets, fresh.snapshot.buckets);
        await fresh.after?.();
      }, { db: supabase as unknown as LockDb });
    } catch (err) {
      console.error('Club records: the refresh after the answer failed:', errorCode(err));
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
  const [read, switched] = await Promise.all([readClubRecords(supabase), approvalMode(supabase)]);
  // On, and its table is gone though this one was made with it: not known, which is not off.
  const mode = switched === 'off' && read?.approvals ? await approvalMode(supabase, true) : switched;
  const stored = read;
  const answer = (snapshot: ClubRecordsSnapshot, recomputed: boolean) => {
    const { approvals: _mark, ...rest } = snapshot;
    void _mark;
    return { snapshot: rest as ClubRecordsSnapshot, recomputed };
  };
  // Not known whether approvals are asked for, or what was decided: what everybody saw last stays, and nothing is written.
  if (mode === 'unknown') {
    if (stored) return answer(stored, false);
    throw new Error('club records: the approval switch was not read and there is no stored table');
  }
  const approvals = mode === 'on';
  // Stored before the switch went on or off: it may not go on being served as it is.
  const turned = !!stored && !!stored.approvals !== approvals;
  const wants = turned || isStale(stored) || (opts.refresh === true && refreshAllowed(stored));
  if (!wants && stored) return answer(stored, false);
  if (opts.readOnly && stored) return answer(stored, false);
  if (stored && !turned && !opts.refresh && mayServeOld(stored) && (await clubSwitchOn('club_records_serve_old', supabase))) {
    refreshBehind(supabase, stored, approvals);
    return answer(stored, false);
  }

  try {
    if (opts.readOnly) return answer((await compute(supabase, approvals ? { stored } : null)).snapshot, true);
    const snapshot = await (opts.refresh ? recompute(supabase, stored, approvals) : recomputeOnce(supabase, stored, approvals));
    return answer(snapshot, true);
  } catch (err) {
    if (stored) {
      console.error('Club records recompute failed; serving stale snapshot:', errorCode(err));
      return answer(stored, false);
    }
    throw err;
  }
}
