/**
 * Youth GPS purge (owner 15.12, "no maps for anyone in U21"): find the GPS / location / route data already
 * STORED for U21 youth athletes, and remove it, but only when explicitly asked.
 *
 * #621 (`youth_no_gps_store`) stops new writes. This handles what was stored before it. Driven by
 * `scripts/youth-gps-purge.mts`. DRY-RUN IS THE DEFAULT: `planYouthGpsPurge` only reads. `executeYouthGpsPurge`
 * is the one write path. The script calls it only after `--execute`, a written backup and a typed confirmation.
 *
 * Who counts as youth: `athletes.is_youth = true` OR `role = 'u21'`, matching lib/youth/world.ts
 * (`youthAthleteIds`) plus the role (migration 414 makes `u21` imply `is_youth`). Every status counts, so a removed
 * youth's GPS is covered too. Before migration 414 there is no `is_youth` column, and only the role is read.
 *
 * What is covered (the #621 writer list, plus the other per-athlete location stores):
 *  - `athlete_activities`: start/end lat-lng, `location_name`, `gps_points`, `route_preview(_hd)` (trigger-derived
 *    from gps_points), `strava_gpx_url`, `has_polyline = true`.
 *  - storage: `.gpx` files under `<athleteId>/` in the private `run-gpx` bucket and the legacy public `run-chat` bucket.
 *  - `race_positions` (live race position rows) and `race_entries.livetrack_url` (a Garmin LiveTrack link is a live
 *    location).
 *  - Reported, NOT purged: `run_meetups` a youth hosts. Its place is a club meeting point the youth chose to publish,
 *    not a recorded track.
 * Not location: `activity_streams.series` (t/d/v/hr/elev only), `strava_streams` (counts + a `has_latlng` boolean).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';

/** Place/route columns on `athlete_activities` (same list as STORED_GPS_COLUMNS in #621's no-gps-store.ts). */
export const YOUTH_GPS_ACTIVITY_COLUMNS = [
  'start_lat', 'start_lng', 'end_lat', 'end_lng', 'location_name', 'gps_points', 'has_polyline', 'strava_gpx_url',
  'route_preview', 'route_preview_hd',
] as const;
export type GpsColumn = (typeof YOUTH_GPS_ACTIVITY_COLUMNS)[number];

/** Buckets that hold a run's GPX, path `<athleteId>/<stravaId>.gpx` (lib/strava/gpx-store.ts; run-chat = legacy public). */
export const GPX_BUCKETS = ['run-gpx', 'run-chat'] as const;

/** What the purge writes on `athlete_activities`. Everything goes to NULL except `has_polyline`, which goes to false. */
export const ACTIVITY_CLEAR: Record<GpsColumn, null | false> = Object.fromEntries(
  YOUTH_GPS_ACTIVITY_COLUMNS.map((c) => [c, c === 'has_polyline' ? false : null]),
) as Record<GpsColumn, null | false>;

const CHUNK = 100;
const PAGE = 1000;

type Db = Pick<SupabaseClient, 'from' | 'storage'>;

export interface YouthGpsPlan {
  youthAthletes: string[];
  /** Youth athletes with at least one stored item below. */
  affectedAthletes: string[];
  /** athlete_activities rows per column holding data (`has_polyline` = rows where it is true). */
  activityColumns: Record<GpsColumn, number>;
  /** athlete_activities rows with any of the columns set (the rows an execute updates). */
  activityRows: string[];
  gpxFiles: { bucket: string; path: string }[];
  racePositions: number;
  raceLivetrackLinks: number;
  /** Informational only, never purged. */
  meetupsHosted: number;
  /** Reads that could not answer. A table or column that is missing counts as zero, not as an error. */
  notes: string[];
  errors: string[];
}

const chunks = <T,>(xs: T[], n = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

const errMsg = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e));

/** The youth athlete ids. Throws on a failed read: a dry-run must never report "0" because a read failed. */
export async function findYouthAthletes(db: Db): Promise<{ ids: string[]; notes: string[] }> {
  const ids = new Set<string>();
  const notes: string[] = [];
  const flag = await db.from('athletes').select('id').eq('is_youth', true);
  if (flag.error) {
    if (!isMissingColumn(flag.error, 'is_youth')) throw new Error(`athletes.is_youth read failed: ${errMsg(flag.error)}`);
    notes.push('athletes.is_youth missing (migration 414 not applied): youth = role u21 only');
  } else for (const r of (flag.data ?? []) as { id: string }[]) ids.add(r.id);
  const role = await db.from('athletes').select('id').eq('role', 'u21');
  if (role.error) throw new Error(`athletes.role read failed: ${errMsg(role.error)}`);
  for (const r of (role.data ?? []) as { id: string }[]) ids.add(r.id);
  return { ids: [...ids].sort(), notes };
}

/** Every row a filter matches, paged past PostgREST's 1000-row cap. */
async function allRows<T>(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await run(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (Array.isArray(data) ? data : []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** READ ONLY. Every count the dry-run prints. */
export async function planYouthGpsPurge(db: Db): Promise<YouthGpsPlan> {
  const { ids, notes } = await findYouthAthletes(db);
  const plan: YouthGpsPlan = {
    youthAthletes: ids, affectedAthletes: [], activityRows: [], gpxFiles: [], racePositions: 0, raceLivetrackLinks: 0,
    meetupsHosted: 0, notes, errors: [],
    activityColumns: Object.fromEntries(YOUTH_GPS_ACTIVITY_COLUMNS.map((c) => [c, 0])) as Record<GpsColumn, number>,
  };
  if (!ids.length) return plan;
  const affected = new Set<string>();
  const rowIds = new Set<string>();

  // athlete_activities, one column at a time (simple filters, exact per-column counts).
  for (const col of YOUTH_GPS_ACTIVITY_COLUMNS) {
    for (const part of chunks(ids)) {
      try {
        const rows = await allRows<{ id: string; athlete_id: string }>((from, to) => {
          const q = db.from('athlete_activities').select('id, athlete_id').in('athlete_id', part);
          return (col === 'has_polyline' ? q.eq(col, true) : q.not(col, 'is', null)).order('id').range(from, to);
        });
        plan.activityColumns[col] += rows.length;
        for (const r of rows) { rowIds.add(r.id); affected.add(r.athlete_id); }
      } catch (e) {
        if (isSchemaMissing(e)) { notes.push(`athlete_activities.${col} missing: counted as 0`); break; }
        plan.errors.push(`athlete_activities.${col}: ${errMsg(e)}`);
        break;
      }
    }
  }
  plan.activityRows = [...rowIds].sort();

  // GPX files in storage.
  for (const bucket of GPX_BUCKETS) {
    for (const athleteId of ids) {
      for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await db.storage.from(bucket).list(athleteId, { limit: PAGE, offset });
        if (error) {
          if (/not found/i.test(errMsg(error))) { notes.push(`bucket ${bucket} not found: counted as 0`); break; }
          plan.errors.push(`storage ${bucket}/${athleteId}: ${errMsg(error)}`);
          break;
        }
        const files = (data ?? []) as { name: string }[];
        for (const f of files) {
          if (!/\.gpx$/i.test(f.name)) continue;
          plan.gpxFiles.push({ bucket, path: `${athleteId}/${f.name}` });
          affected.add(athleteId);
        }
        if (files.length < PAGE) break;
      }
      if (plan.notes.includes(`bucket ${bucket} not found: counted as 0`)) break;
    }
  }

  // Race-live location and the "reported only" meetups.
  // `track` = the rows are purged, so their athlete counts as affected (false for the reported-only meetups).
  const counted = async (label: string, table: string, build: (part: string[]) => PromiseLike<{ data: unknown; error: unknown }>, athleteCol: string, track = true) => {
    let n = 0;
    for (const part of chunks(ids)) {
      const { data, error } = await build(part);
      if (error) {
        if (isSchemaMissing(error)) { notes.push(`${table} missing: counted as 0`); return 0; }
        plan.errors.push(`${label}: ${errMsg(error)}`);
        return n;
      }
      const rows = (Array.isArray(data) ? data : []) as Record<string, string>[];
      n += rows.length;
      if (track) for (const r of rows) affected.add(r[athleteCol]);
    }
    return n;
  };
  plan.racePositions = await counted('race_positions', 'race_positions',
    (part) => db.from('race_positions').select('athlete_id').in('athlete_id', part), 'athlete_id');
  plan.raceLivetrackLinks = await counted('race_entries.livetrack_url', 'race_entries',
    (part) => db.from('race_entries').select('athlete_id').in('athlete_id', part).not('livetrack_url', 'is', null), 'athlete_id');
  plan.meetupsHosted = await counted('run_meetups', 'run_meetups',
    (part) => db.from('run_meetups').select('host_athlete_id').in('host_athlete_id', part), 'host_athlete_id', false);

  plan.affectedAthletes = [...affected].sort();
  return plan;
}

/** The dry-run report, one line per table/column/bucket. */
export function formatPlan(plan: YouthGpsPlan): string {
  const lines = [
    `youth athletes (is_youth OR role u21): ${plan.youthAthletes.length}`,
    `youth athletes with stored GPS/location: ${plan.affectedAthletes.length}`,
    `athlete_activities rows with any GPS column: ${plan.activityRows.length}`,
    ...YOUTH_GPS_ACTIVITY_COLUMNS.map((c) => `  athlete_activities.${c}${c === 'has_polyline' ? ' = true' : ' IS NOT NULL'}: ${plan.activityColumns[c]}`),
    ...GPX_BUCKETS.map((b) => `storage ${b}: ${plan.gpxFiles.filter((f) => f.bucket === b).length} .gpx file(s)`),
    `race_positions rows: ${plan.racePositions}`,
    `race_entries.livetrack_url IS NOT NULL: ${plan.raceLivetrackLinks}`,
    `run_meetups hosted by youth (reported only, NOT purged): ${plan.meetupsHosted}`,
  ];
  for (const n of plan.notes) lines.push(`note: ${n}`);
  for (const e of plan.errors) lines.push(`ERROR: ${e}`);
  return lines.join('\n');
}

/** Anything to remove at all. */
export const planIsEmpty = (p: YouthGpsPlan) =>
  !p.activityRows.length && !p.gpxFiles.length && !p.racePositions && !p.raceLivetrackLinks;

/** The phrase the operator must type. It carries the count, so a stale confirmation can't pass. */
export const confirmationPhrase = (p: YouthGpsPlan) => `DELETE GPS FOR ${p.affectedAthletes.length} YOUTH`;

export interface YouthGpsBackup {
  takenAt: string;
  youthAthletes: string[];
  activities: Record<string, unknown>[];
  racePositions: Record<string, unknown>[];
  raceEntries: Record<string, unknown>[];
  gpx: { bucket: string; path: string; content: string }[];
}

/** READ ONLY. Everything an execute would remove, so it can be restored by hand. Throws if any piece can't be read. */
export async function exportYouthGps(db: Db, plan: YouthGpsPlan, now = new Date()): Promise<YouthGpsBackup> {
  const backup: YouthGpsBackup = { takenAt: now.toISOString(), youthAthletes: plan.youthAthletes, activities: [], racePositions: [], raceEntries: [], gpx: [] };
  const cols = ['id', 'athlete_id', ...YOUTH_GPS_ACTIVITY_COLUMNS].join(', ');
  for (const part of chunks(plan.activityRows)) {
    const { data, error } = await db.from('athlete_activities').select(cols).in('id', part);
    if (error) throw new Error(`backup athlete_activities: ${errMsg(error)}`);
    backup.activities.push(...((data ?? []) as unknown as Record<string, unknown>[]));
  }
  if (plan.racePositions) for (const part of chunks(plan.youthAthletes)) {
    const { data, error } = await db.from('race_positions').select('*').in('athlete_id', part);
    if (error) throw new Error(`backup race_positions: ${errMsg(error)}`);
    backup.racePositions.push(...((data ?? []) as Record<string, unknown>[]));
  }
  if (plan.raceLivetrackLinks) for (const part of chunks(plan.youthAthletes)) {
    const { data, error } = await db.from('race_entries').select('event_id, athlete_id, livetrack_url, livetrack_state')
      .in('athlete_id', part).not('livetrack_url', 'is', null);
    if (error) throw new Error(`backup race_entries: ${errMsg(error)}`);
    backup.raceEntries.push(...((data ?? []) as Record<string, unknown>[]));
  }
  for (const f of plan.gpxFiles) {
    const { data, error } = await db.storage.from(f.bucket).download(f.path);
    if (error || !data) throw new Error(`backup ${f.bucket}/${f.path}: ${errMsg(error ?? 'no data')}`);
    backup.gpx.push({ ...f, content: await data.text() });
  }
  return backup;
}

export interface PurgeResult { activitiesCleared: number; gpxRemoved: number; racePositionsDeleted: number; livetrackCleared: number; errors: string[] }

/**
 * THE ONLY WRITE PATH. Call it only after `--execute`, a written backup and the typed confirmation (the script
 * enforces all three). It works from the plan's ids, so nothing outside the youth set is touched.
 */
export async function executeYouthGpsPurge(db: Db, plan: YouthGpsPlan): Promise<PurgeResult> {
  const res: PurgeResult = { activitiesCleared: 0, gpxRemoved: 0, racePositionsDeleted: 0, livetrackCleared: 0, errors: [] };
  const youth = new Set(plan.youthAthletes);
  for (const part of chunks(plan.activityRows)) {
    const { data, error } = await db.from('athlete_activities').update(ACTIVITY_CLEAR).in('id', part)
      .in('athlete_id', plan.youthAthletes).select('id');
    if (error) res.errors.push(`athlete_activities: ${errMsg(error)}`);
    else res.activitiesCleared += Array.isArray(data) ? data.length : 0;
  }
  for (const bucket of GPX_BUCKETS) {
    const paths = plan.gpxFiles.filter((f) => f.bucket === bucket && youth.has(f.path.split('/')[0])).map((f) => f.path);
    for (const part of chunks(paths)) {
      const { data, error } = await db.storage.from(bucket).remove(part);
      if (error) res.errors.push(`storage ${bucket}: ${errMsg(error)}`);
      else res.gpxRemoved += Array.isArray(data) ? data.length : part.length;
    }
  }
  if (plan.racePositions) for (const part of chunks(plan.youthAthletes)) {
    const { data, error } = await db.from('race_positions').delete().in('athlete_id', part).select('athlete_id');
    if (error) res.errors.push(`race_positions: ${errMsg(error)}`);
    else res.racePositionsDeleted += Array.isArray(data) ? data.length : 0;
  }
  if (plan.raceLivetrackLinks) for (const part of chunks(plan.youthAthletes)) {
    const { data, error } = await db.from('race_entries').update({ livetrack_url: null, livetrack_state: null })
      .in('athlete_id', part).not('livetrack_url', 'is', null).select('athlete_id');
    if (error) res.errors.push(`race_entries: ${errMsg(error)}`);
    else res.livetrackCleared += Array.isArray(data) ? data.length : 0;
  }
  return res;
}

/** The read-only SQL behind the dry-run, for the owner's SQL editor (same counts, no script needed). */
export const YOUTH_GPS_DRY_RUN_SQL = `-- Youth GPS purge, DRY RUN. Read-only: SELECTs only.
WITH youth AS (
  SELECT id FROM athletes WHERE is_youth IS TRUE OR role = 'u21'
), act AS (
  SELECT a.* FROM athlete_activities a JOIN youth y ON y.id = a.athlete_id
)
SELECT 'youth athletes' AS item, count(*) AS n FROM youth
UNION ALL SELECT 'youth athletes with stored GPS/location', count(DISTINCT athlete_id) FROM (
  SELECT athlete_id FROM act WHERE start_lat IS NOT NULL OR start_lng IS NOT NULL OR end_lat IS NOT NULL OR end_lng IS NOT NULL
    OR location_name IS NOT NULL OR gps_points IS NOT NULL OR has_polyline IS TRUE OR strava_gpx_url IS NOT NULL
    OR route_preview IS NOT NULL OR route_preview_hd IS NOT NULL
  UNION SELECT (storage.foldername(name))[1]::uuid FROM storage.objects
    WHERE bucket_id IN ('run-gpx', 'run-chat') AND name ILIKE '%.gpx' AND (storage.foldername(name))[1] IN (SELECT id::text FROM youth)
  UNION SELECT athlete_id FROM race_positions WHERE athlete_id IN (SELECT id FROM youth)
  UNION SELECT athlete_id FROM race_entries WHERE livetrack_url IS NOT NULL AND athlete_id IN (SELECT id FROM youth)
) s
UNION ALL SELECT 'athlete_activities rows with any GPS column', count(*) FROM act
  WHERE start_lat IS NOT NULL OR start_lng IS NOT NULL OR end_lat IS NOT NULL OR end_lng IS NOT NULL
    OR location_name IS NOT NULL OR gps_points IS NOT NULL OR has_polyline IS TRUE OR strava_gpx_url IS NOT NULL
    OR route_preview IS NOT NULL OR route_preview_hd IS NOT NULL
UNION ALL SELECT 'athlete_activities.start_lat', count(*) FROM act WHERE start_lat IS NOT NULL
UNION ALL SELECT 'athlete_activities.start_lng', count(*) FROM act WHERE start_lng IS NOT NULL
UNION ALL SELECT 'athlete_activities.end_lat', count(*) FROM act WHERE end_lat IS NOT NULL
UNION ALL SELECT 'athlete_activities.end_lng', count(*) FROM act WHERE end_lng IS NOT NULL
UNION ALL SELECT 'athlete_activities.location_name', count(*) FROM act WHERE location_name IS NOT NULL
UNION ALL SELECT 'athlete_activities.gps_points', count(*) FROM act WHERE gps_points IS NOT NULL
UNION ALL SELECT 'athlete_activities.has_polyline = true', count(*) FROM act WHERE has_polyline IS TRUE
UNION ALL SELECT 'athlete_activities.strava_gpx_url', count(*) FROM act WHERE strava_gpx_url IS NOT NULL
UNION ALL SELECT 'athlete_activities.route_preview', count(*) FROM act WHERE route_preview IS NOT NULL
UNION ALL SELECT 'athlete_activities.route_preview_hd', count(*) FROM act WHERE route_preview_hd IS NOT NULL
UNION ALL SELECT 'storage ' || bucket_id || ' .gpx files', count(*) FROM storage.objects
  WHERE bucket_id IN ('run-gpx', 'run-chat') AND name ILIKE '%.gpx' AND (storage.foldername(name))[1] IN (SELECT id::text FROM youth)
  GROUP BY bucket_id
UNION ALL SELECT 'race_positions rows', count(*) FROM race_positions WHERE athlete_id IN (SELECT id FROM youth)
UNION ALL SELECT 'race_entries.livetrack_url', count(*) FROM race_entries WHERE livetrack_url IS NOT NULL AND athlete_id IN (SELECT id FROM youth)
UNION ALL SELECT 'run_meetups hosted by youth (reported only)', count(*) FROM run_meetups WHERE host_athlete_id IN (SELECT id FROM youth);`;

export interface PurgeCliDeps {
  db: Db;
  argv: string[];
  log: (line: string) => void;
  /** Asks the operator a question on the terminal; resolves with what they typed. */
  ask: (question: string) => Promise<string>;
  /** Writes the backup; resolves with where it went. Must throw if it could not be written. */
  writeBackup: (backup: YouthGpsBackup, dir: string) => Promise<string>;
  now?: () => Date;
}

/**
 * The script's whole flow, injectable for tests. Exit code 0 = done (or a dry-run), 1 = refused or failed.
 *  - no `--execute`: dry-run. Reads, prints the counts, writes nothing, never asks.
 *  - `--execute`: plan → refuse on any read error → BACKUP (all rows + GPX files, written and printed) →
 *    the typed phrase → purge → a fresh dry-run to show what is left.
 */
export async function runYouthGpsPurgeCli(deps: PurgeCliDeps): Promise<number> {
  const { db, argv, log } = deps;
  const now = deps.now ?? (() => new Date());
  if (argv.includes('--sql')) { log(YOUTH_GPS_DRY_RUN_SQL); return 0; }
  const execute = argv.includes('--execute');
  const dirArg = argv.find((a) => a.startsWith('--backup-dir='));
  log(execute ? '== youth GPS purge: EXECUTE requested ==' : '== youth GPS purge: DRY RUN (nothing is changed; --execute to purge) ==');

  const plan = await planYouthGpsPurge(db);
  log(formatPlan(plan));
  if (argv.includes('--json')) log(JSON.stringify({ ...plan, gpxFiles: plan.gpxFiles.length }, null, 2));
  if (!execute) return plan.errors.length ? 1 : 0;

  if (plan.errors.length) { log('REFUSED: some reads failed (above). Nothing was changed.'); return 1; }
  if (planIsEmpty(plan)) { log('Nothing to purge. Nothing was changed.'); return 0; }

  log('');
  log('WARNING: run this only after #621 is merged and `youth_no_gps_store` is ON. Otherwise the next Strava/Garmin');
  log('sync or route repair can write a youth run\'s route back.');
  log('');
  log('Step 1/3: backup. Every row and file below is exported before anything is removed.');
  const backup = await exportYouthGps(db, plan, now());
  const dir = dirArg ? dirArg.slice('--backup-dir='.length) : `youth-gps-backup-${now().toISOString().replace(/[:.]/g, '-')}`;
  const where = await deps.writeBackup(backup, dir);
  log(`  backup written: ${where}`);
  log(`  ${backup.activities.length} activity rows, ${backup.gpx.length} GPX files, ${backup.racePositions.length} race positions, ${backup.raceEntries.length} LiveTrack links`);

  const phrase = confirmationPhrase(plan);
  log('');
  log('Step 2/3: confirmation. This DELETES production data and cannot be undone except from the backup above.');
  const typed = (await deps.ask(`Type exactly "${phrase}" to continue: `)).trim();
  if (typed !== phrase) { log('REFUSED: the confirmation did not match. Nothing was changed.'); return 1; }

  log('Step 3/3: purge.');
  const res = await executeYouthGpsPurge(db, plan);
  log(`  athlete_activities cleared: ${res.activitiesCleared}`);
  log(`  GPX files removed: ${res.gpxRemoved}`);
  log(`  race_positions deleted: ${res.racePositionsDeleted}`);
  log(`  LiveTrack links cleared: ${res.livetrackCleared}`);
  for (const e of res.errors) log(`ERROR: ${e}`);
  log('');
  log('After:');
  log(formatPlan(await planYouthGpsPurge(db)));
  return res.errors.length ? 1 : 0;
}
