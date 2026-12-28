/**
 * RACE RESULTS v2 — the DB half (rules in ./match.ts, the paste in ./backfill.ts).
 *
 * Reads: events, race_live_config (gun + zone), race_entries (the roster), race_splits (the official finish
 * = 'finish' at source 'manual'), athlete_activities (the watch), race_result_links (staff decisions,
 * migration 404 — absent = no decisions, `linksReady: false`).
 * Writes, staff only and only through the routes:
 *   - the backfill's apply: race_splits finish at 'manual' through storeSplits (the write path the organizer
 *     job and the manual split use; a lower-ranked source never overwrites it). No push, no feed card: a
 *     backfill after the race announces nothing. With `publish`, also race_results (163, the champions table,
 *     which the club records read official times from), quietly;
 *   - a staff decision (attach a run / no run / hide) → race_result_links. 503-style 'unavailable' before 404.
 */
import { withoutOnlyMeRuns, type OnlyMeViewer } from '@/lib/feed/only-me';
import type { SupabaseClient } from '@supabase/supabase-js';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr } from '@/lib/utils';
import { storeSplits } from '@/lib/race-live/server';
import {
  BIB_DELAY_MS, OFFICIAL_RESULTS_USER_AGENT, REQUEST_TIMEOUT_MS, ROUND_BUDGET_MS,
  blockedReason, isValenciaMarathon, matchOfficialRow, parseResultsHtml, searchBody, valenciaSearchUrl,
} from '@/lib/race-live/official-results';
import {
  championDistance, courseMeters, deriveRow, raceTimeZone,
  type Decision, type DerivedRow, type RaceFrame, type WatchRun, type WatchSource,
} from './match';
import type { BackfillPlanRow, CurrentFinish, PasteRow, RosterEntry } from './backfill';

type Db = SupabaseClient;

export const LINKS_TABLE = 'race_result_links';

export interface RaceEvent { id: string; name: string | null; location: string | null; date: string | null; race_class: string | null; distances: string[] | null }

export interface Loaded {
  event: RaceEvent;
  frame: RaceFrame | null;
  roster: RosterEntry[];
  official: Map<string, CurrentFinish>;
  rows: DerivedRow[];
  linksReady: boolean;
  /** The marks of `only_me_everywhere` were not read: other members' watch runs are not in `rows`. */
  missing?: ['marks'];
}

export async function readEvent(db: Db, eventId: string): Promise<RaceEvent | null> {
  const { data, error } = await db.from('events').select('id, name, location, date, race_class, distances').eq('id', eventId).maybeSingle();
  if (error) throw new Error(`events: ${error.message}`);
  return (data as RaceEvent | null) ?? null;
}

/** Gun + configured zone. race_time_zone is migration 404, race_start_at 320: either may be missing. */
async function readConfig(db: Db, eventId: string): Promise<{ gunAt: string | null; zone: string | null }> {
  for (const cols of ['race_start_at, race_time_zone', 'race_start_at']) {
    const { data, error } = await db.from('race_live_config').select(cols).eq('event_id', eventId).maybeSingle();
    if (!error) {
      const row = (data ?? {}) as { race_start_at?: string | null; race_time_zone?: string | null };
      return { gunAt: row.race_start_at ?? null, zone: row.race_time_zone ?? null };
    }
    if (!isMissingColumn(error) && !isMissingTable(error)) throw new Error(`race_live_config: ${error.message}`);
    if (isMissingTable(error)) break;
  }
  return { gunAt: null, zone: null };
}

export async function readRoster(db: Db, eventId: string): Promise<RosterEntry[]> {
  const { data, error } = await db.from('race_entries').select('athlete_id, bib, live_opt_out').eq('event_id', eventId);
  if (error) throw new Error(`race_entries: ${error.message}`);
  const entries = (data || []) as Array<{ athlete_id: string; bib: string | null; live_opt_out: boolean | null }>;
  const ids = entries.map((e) => String(e.athlete_id));
  const names = new Map<string, string | null>();
  if (ids.length) {
    const { data: people, error: pErr } = await db.from('athletes').select('id, name').in('id', ids);
    if (pErr) throw new Error(`athletes: ${pErr.message}`);
    for (const p of (people || []) as Array<{ id: string; name: string | null }>) names.set(String(p.id), p.name ?? null);
  }
  return entries.map((e) => ({ athleteId: String(e.athlete_id), bib: e.bib ?? null, name: names.get(String(e.athlete_id)) ?? null, optOut: !!e.live_opt_out }));
}

/** Every stored finish; the official one is source 'manual'. */
export async function readFinishes(db: Db, eventId: string): Promise<Map<string, CurrentFinish>> {
  const { data, error } = await db.from('race_splits').select('athlete_id, elapsed_sec, source').eq('event_id', eventId).eq('point', 'finish');
  if (error) throw new Error(`race_splits: ${error.message}`);
  return new Map(((data || []) as Array<{ athlete_id: string; elapsed_sec: number; source: string }>)
    .filter((r) => Number(r.elapsed_sec) > 0)
    .map((r) => [String(r.athlete_id), { sec: Math.round(Number(r.elapsed_sec)), source: String(r.source) }]));
}

interface ActivityRow {
  id: string; athlete_id: string; start_time: string; distance: number | string | null; duration: number | string | null;
  elapsed_duration?: number | string | null; garmin_activity_id?: number | string | null; strava_activity_id?: number | string | null;
  apple_workout_uuid?: string | null; has_polyline?: boolean | null;
}

function sourceOf(r: ActivityRow): WatchSource {
  if (r.garmin_activity_id !== null && r.garmin_activity_id !== undefined && Number(r.garmin_activity_id) > 0) return 'garmin';
  if (r.strava_activity_id !== null && r.strava_activity_id !== undefined && String(r.strava_activity_id) !== '') return 'strava';
  if (r.apple_workout_uuid) return 'apple';
  return 'other';
}

/** The runners' runs from the day before to the day after (the rules pick the day). Columns added later degrade. */
export async function readRuns(db: Db, ids: string[], date: string): Promise<WatchRun[]> {
  if (!ids.length) return [];
  const from = `${addDaysToDateStr(date, -1)}T00:00:00`;
  const to = `${addDaysToDateStr(date, 1)}T23:59:59`;
  const base = 'id, athlete_id, start_time, distance, duration, garmin_activity_id, strava_activity_id';
  let rows: ActivityRow[] | null = null;
  for (const cols of [`${base}, elapsed_duration, apple_workout_uuid, has_polyline`, `${base}, elapsed_duration`, base]) {
    const { data, error } = await db.from('athlete_activities').select(cols).in('athlete_id', ids).or(RUNS_ONLY_OR)
      .gte('start_time', from).lte('start_time', to).limit(2000);
    if (!error) { rows = (data || []) as unknown as ActivityRow[]; break; }
    // A failed read is not "no run": that would flag every runner `no_run`.
    if (!isMissingColumn(error)) throw new Error(`athlete_activities: ${error.message}`);
  }
  return (rows ?? []).map((r) => ({
    id: String(r.id), athleteId: String(r.athlete_id), startTime: String(r.start_time),
    distanceM: Number(r.distance) || 0, movingSec: Number(r.duration) || 0,
    elapsedSec: Number(r.elapsed_duration) > 0 ? Number(r.elapsed_duration) : null,
    source: sourceOf(r), hasMap: !!r.has_polyline,
  }));
}

/** Staff decisions; before migration 404 there are none and `ready` is false. */
export async function readDecisions(db: Db, eventId: string): Promise<{ ready: boolean; byAthlete: Map<string, Decision> }> {
  const { data, error } = await db.from(LINKS_TABLE).select('athlete_id, decision, activity_id').eq('event_id', eventId);
  if (error) {
    if (isMissingTable(error) || isMissingColumn(error)) return { ready: false, byAthlete: new Map() };
    throw new Error(`${LINKS_TABLE}: ${error.message}`);
  }
  const byAthlete = new Map<string, Decision>();
  for (const r of (data || []) as Array<{ athlete_id: string; decision: string; activity_id: string | null }>) {
    if (r.decision === 'attach' && r.activity_id) byAthlete.set(String(r.athlete_id), { kind: 'attach', activityId: String(r.activity_id) });
    else if (r.decision === 'no_run') byAthlete.set(String(r.athlete_id), { kind: 'no_run' });
    else if (r.decision === 'hide') byAthlete.set(String(r.athlete_id), { kind: 'hide' });
  }
  return { ready: true, byAthlete };
}

/** Everything one race's results need, derived. null = no such event. `viewer`: runs marked "רק אני" are left out for them (`only_me_everywhere`, off). */
export async function loadRaceResultsV2(db: Db, eventId: string, viewer?: OnlyMeViewer): Promise<Loaded | null> {
  const event = await readEvent(db, eventId);
  if (!event) return null;
  const [cfg, roster, official, decisions] = await Promise.all([readConfig(db, eventId), readRoster(db, eventId), readFinishes(db, eventId), readDecisions(db, eventId)]);
  const date = event.date ? String(event.date).slice(0, 10) : null;
  const frame: RaceFrame | null = date
    ? { date, gunAt: cfg.gunAt, timeZone: raceTimeZone(event, cfg.zone), courseM: courseMeters(event) }
    : null;
  const attachedIds = [...decisions.byAthlete.values()].flatMap((d) => (d.kind === 'attach' ? [d.activityId] : []));
  const read = frame ? await readRuns(db, roster.map((e) => e.athleteId), frame.date) : [];
  // A run staff attached may sit outside the ±1 day net: read those by id.
  const missing = attachedIds.filter((id) => !read.some((r) => r.id === id));
  if (missing.length) {
    const { data } = await db.from('athlete_activities').select('id, athlete_id, start_time, distance, duration, garmin_activity_id, strava_activity_id').in('id', missing);
    for (const r of (data || []) as unknown as ActivityRow[]) read.push({ id: String(r.id), athleteId: String(r.athlete_id), startTime: String(r.start_time), distanceM: Number(r.distance) || 0, movingSec: Number(r.duration) || 0, elapsedSec: null, source: sourceOf(r), hasMap: false });
  }
  let unread = false as boolean;
  const runs = viewer
    ? await withoutOnlyMeRuns(db, viewer, read, (r) => ({ id: r.id, athlete_id: r.athleteId, start_time: r.startTime, distance: r.distanceM, duration: r.movingSec }), () => { unread = true; })
    : read;
  const rows = frame
    ? roster.map((e) => {
      const fin = official.get(e.athleteId);
      return deriveRow({
        athleteId: e.athleteId, name: e.name ?? '', bib: e.bib, optOut: e.optOut,
        officialSec: fin && fin.source === 'manual' ? fin.sec : null,
        runs: runs.filter((r) => r.athleteId === e.athleteId),
        decision: decisions.byAthlete.get(e.athleteId) ?? null,
      }, frame);
    })
    : [];
  return { event, frame, roster, official, rows, linksReady: decisions.ready, ...(unread && { missing: ['marks'] as ['marks'] }) };
}

// ─── staff writes ────────────────────────────────────────────────────────────

export interface ApplyOutcome { written: number; published: number; publishSkipped: string | null }

/**
 * Writes the plan's `change` rows as official finishes (and, with `publish`, the champions rows). Staff route only.
 * `unchanged` / `rejected` rows are never written.
 */
export async function applyBackfill(db: Db, eventId: string, plan: BackfillPlanRow[], opts: { by: string | null; publish: boolean }): Promise<ApplyOutcome> {
  const changes = plan.filter((p) => p.status === 'change' && p.runner && p.seconds !== null);
  if (changes.length) {
    await storeSplits(db, eventId, new Map(changes.map((p) => [p.runner!.athleteId, [{ point: 'finish' as const, elapsedSec: p.seconds! }]])), 'manual');
    console.info('[race-results] backfill applied', { eventId, by: opts.by, rows: changes.map((p) => ({ athleteId: p.runner!.athleteId, sec: p.seconds, was: p.current })) });
  }
  if (!opts.publish) return { written: changes.length, published: 0, publishSkipped: null };
  const pub = await publishChampions(db, eventId, plan.filter((p) => (p.status === 'change' || p.status === 'unchanged') && p.runner).map((p) => p.runner!.athleteId), opts.by);
  return { written: changes.length, ...pub };
}

/**
 * Official finishes → race_results (163), quietly (no feed card). One live row per runner + race day + distance:
 * an existing one is updated, never doubled. The linked activity is the derived watch run (unique in 163, so a run
 * already linked elsewhere is left unlinked).
 */
export async function publishChampions(db: Db, eventId: string, athleteIds: string[], by: string | null): Promise<{ published: number; publishSkipped: string | null }> {
  if (!athleteIds.length) return { published: 0, publishSkipped: null };
  const loaded = await loadRaceResultsV2(db, eventId);
  if (!loaded?.frame) return { published: 0, publishSkipped: 'no race date' };
  const distance = championDistance(loaded.frame.courseM);
  if (!distance) return { published: 0, publishSkipped: 'not a records distance (5K / 10K / half / marathon)' };
  const want = new Set(athleteIds);
  const rows = loaded.rows.filter((r) => want.has(r.athleteId) && r.status === 'official');
  const { data: existing, error } = await db.from('race_results').select('id, athlete_id, activity_id, seconds')
    .in('athlete_id', rows.map((r) => r.athleteId)).eq('race_date', loaded.frame.date).eq('distance', distance).is('deleted_at', null);
  if (error) {
    if (isMissingTable(error)) return { published: 0, publishSkipped: 'migration 163 not applied (race_results)' };
    throw new Error(`race_results: ${error.message}`);
  }
  const runIds = rows.flatMap((r) => (r.watch ? [r.watch.activityId] : []));
  const { data: linked } = runIds.length ? await db.from('race_results').select('activity_id, athlete_id').in('activity_id', runIds).is('deleted_at', null) : { data: [] };
  const takenBy = new Map(((linked || []) as Array<{ activity_id: string; athlete_id: string }>).map((x) => [String(x.activity_id), String(x.athlete_id)]));
  const mine = new Map(((existing || []) as Array<{ id: string; athlete_id: string; activity_id: string | null; seconds: number }>).map((x) => [String(x.athlete_id), x]));
  let published = 0;
  for (const r of rows) {
    const run = r.watch?.activityId ?? null;
    const runFree = run && (!takenBy.has(run) || takenBy.get(run) === r.athleteId) ? run : null;
    const had = mine.get(r.athleteId);
    const res = had
      ? await db.from('race_results').update({ seconds: r.officialSec, ...(had.activity_id ? {} : { activity_id: runFree }) }).eq('id', had.id)
      : await db.from('race_results').insert({ athlete_id: r.athleteId, distance, seconds: r.officialSec, race_date: loaded.frame.date, race_name: (loaded.event.name ?? '').slice(0, 80) || null, activity_id: runFree, created_by: by });
    if (res.error) console.warn('[race-results] champions row not written', r.athleteId, res.error.message);
    else published++;
  }
  return { published, publishSkipped: null };
}

export type LinkAction = 'attach' | 'no_run' | 'hide' | 'clear';

/** A staff decision for one runner of one race. 'unavailable' = migration 404 not applied. */
export async function setDecision(db: Db, eventId: string, athleteId: string, action: LinkAction, activityId: string | null, by: string | null): Promise<'ok' | 'unavailable' | 'failed'> {
  const res = action === 'clear'
    ? await db.from(LINKS_TABLE).delete().eq('event_id', eventId).eq('athlete_id', athleteId)
    : await db.from(LINKS_TABLE).upsert({
      event_id: eventId, athlete_id: athleteId, decision: action, activity_id: action === 'attach' ? activityId : null,
      decided_by: by, decided_at: new Date().toISOString(),
    }, { onConflict: 'event_id,athlete_id' });
  if (!res.error) return 'ok';
  if (isMissingTable(res.error) || isMissingColumn(res.error)) return 'unavailable';
  console.warn('[race-results] decision not saved', eventId, athleteId, res.error.message);
  return 'failed';
}

// ─── the provider fetch (preview only) ───────────────────────────────────────

export interface ProviderDeps { fetcher?: typeof fetch; sleep?: (ms: number) => Promise<void>; clock?: () => number }

export interface ProviderFetch { rows: PasteRow[]; asked: number; unreached: number; refused: string | null; skipped: Array<{ athleteId: string; reason: string }> }

/**
 * The organizer's public search, once per roster bib, the way the race-day job asks it (honest User-Agent,
 * sequential, BIB_DELAY_MS apart, ROUND_BUDGET_MS in all; a refusal stops it). Valencia marathon only. Only a row
 * matchOfficialRow accepts becomes a preview row; nothing is written here.
 */
export async function fetchProviderRows(event: RaceEvent, roster: RosterEntry[], deps: ProviderDeps = {}): Promise<ProviderFetch | null> {
  if (!isValenciaMarathon(event)) return null;
  const fetcher = deps.fetcher ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const clock = deps.clock ?? Date.now;
  const year = Number(String(event.date ?? '').slice(0, 4)) || new Date().getUTCFullYear();
  const url = valenciaSearchUrl(year);
  const out: ProviderFetch = { rows: [], asked: 0, unreached: 0, refused: null, skipped: [] };
  // Opted-out runners are never looked up (the race-day job's rule too).
  const withBib = roster.filter((e) => e.bib && String(e.bib).trim() && !e.optOut);
  const started = clock();
  for (const [i, e] of withBib.entries()) {
    if (clock() - started >= ROUND_BUDGET_MS) { out.unreached = withBib.length - i; break; }
    if (i > 0) await sleep(BIB_DELAY_MS);
    out.asked++;
    try {
      const res = await fetcher(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'user-agent': OFFICIAL_RESULTS_USER_AGENT },
        body: searchBody(String(e.bib).trim()), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), cache: 'no-store',
      });
      const html = await res.text();
      const blocked = blockedReason(res.status, html);
      if (blocked) { out.refused = blocked; out.unreached = withBib.length - i - 1; break; }
      if (!res.ok) { out.skipped.push({ athleteId: e.athleteId, reason: `http ${res.status}` }); continue; }
      const parsed = parseResultsHtml(html);
      if ('error' in parsed) { out.refused = 'page layout changed'; out.unreached = withBib.length - i - 1; break; }
      const m = matchOfficialRow(parsed.rows, { athleteId: e.athleteId, bib: String(e.bib), name: e.name, gender: null });
      if (!m.ok) { out.skipped.push({ athleteId: e.athleteId, reason: m.reason }); continue; }
      out.rows.push({ line: out.rows.length + 1, athleteId: e.athleteId, bib: String(e.bib), name: m.row.name, chip: m.chipSec, gun: m.row.gunSec, times: [], badTime: false });
    } catch {
      out.skipped.push({ athleteId: e.athleteId, reason: 'unreachable' });
    }
  }
  return out;
}
