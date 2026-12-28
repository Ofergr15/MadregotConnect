/**
 * POST-RACE RESULTS DATA (task 179, Valencia 2026-12-06).
 *
 * One finish time per runner on the board, reconciled from two kinds of source:
 *   live      — race_splits 'finish' (manual chip time > organizer feed > LiveTrack > replay)
 *   activity  — the runner's synced run that day (athlete_activities), marathon-length
 *
 * Owner rule: **the official chip time wins, then Garmin.** Order when more than one is known:
 *   staff-typed official chip time (live split source 'manual') > garmin activity
 *   > strava activity > any other live finish split (feed, LiveTrack, replay).
 * The chip time is what the race itself measured and what a staff member copied off the
 * official app, so it beats a watch that may have been stopped late (task 214, owner default;
 * #291 shipped "Garmin wins" literally and asked).
 * A Garmin/Strava pair of the same run is the existing twin rule (lib/activity-dedup.ts,
 * migration 081): the Garmin copy survives, so preferring Garmin here is the same choice.
 * Every source found is returned next to the chosen one, with the gap to the live time, so a
 * watch stopped late (or a chip time typed wrong) is visible rather than silently picked.
 *
 * The pure part (pick + order) is below; the DB read is loadRaceResults().
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { cleanSplits, RACE_M, type PointKey, type Split } from './core';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { activityLocalDateStr, addDaysToDateStr } from '@/lib/utils';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { withoutOnlyMeRuns, type OnlyMeViewer } from '@/lib/feed/only-me';

type Db = SupabaseClient;

interface EntryRow { athlete_id: string | number; bib: string | null; goal_sec: number | null; live_opt_out: boolean | null }
/** As read; cleanSplits() drops unknown points and non-finite times. */
interface SplitRow { athlete_id: string | number; point: PointKey; elapsed_sec: number; source: string | null }
interface PersonRow { id: string | number; name: string | null }
interface ActivityRow {
  id: string | number;
  athlete_id: string | number;
  start_time: string;
  distance: number | string | null;
  duration: number | string | null;
  elapsed_duration?: number | string | null;
  garmin_activity_id: number | string | null;
  strava_activity_id: number | string | null;
}

export type LiveSource = 'manual' | 'feed' | 'livetrack' | 'replay';
export type ResultSource = 'garmin' | 'strava' | LiveSource;

/** A synced run counts as the race when its distance is within this band of 42.195 km. */
export const ACTIVITY_MIN_M = Math.round(RACE_M * 0.95);
export const ACTIVITY_MAX_M = Math.round(RACE_M * 1.08);

export interface ActivityCandidate {
  id: string;
  source: 'garmin' | 'strava';
  distanceM: number;
  /** Elapsed (wall clock, pauses included) when known, else moving time — a race is timed elapsed. */
  sec: number;
  startTime: string;
}

export interface RunnerResult {
  athleteId: string;
  name: string;
  bib: string | null;
  goalSec: number | null;
  finishSec: number | null;
  source: ResultSource | null;
  live: { sec: number; source: LiveSource } | null;
  activity: { sec: number; source: 'garmin' | 'strava'; activityId: string; distanceM: number } | null;
  /** chosen − live, when both exist (positive = the chosen time is slower than the live one). */
  deltaToLiveSec: number | null;
  /** Live splits that reached the board, for the results page's split table. */
  splits: Split[];
}

/** The race-day activity of one runner: marathon-length runs that day, Garmin before Strava, then the longest. */
export function pickActivity(cands: ActivityCandidate[]): ActivityCandidate | null {
  const ok = cands.filter((c) => c.sec > 0 && c.distanceM >= ACTIVITY_MIN_M && c.distanceM <= ACTIVITY_MAX_M);
  if (!ok.length) return null;
  return [...ok].sort((a, b) => (a.source === b.source ? b.distanceM - a.distanceM : a.source === 'garmin' ? -1 : 1))[0];
}

/** The staff-typed official chip time wins, then Garmin, then Strava, then any other live finish split. */
export function reconcile(live: { sec: number; source: LiveSource } | null, activity: ActivityCandidate | null): Pick<RunnerResult, 'finishSec' | 'source' | 'deltaToLiveSec'> {
  // The activity stays on the row (RunnerResult.activity) so its gap to the chip time is still visible.
  if (live?.source === 'manual') return { finishSec: live.sec, source: 'manual', deltaToLiveSec: 0 };
  if (activity) {
    return { finishSec: activity.sec, source: activity.source, deltaToLiveSec: live ? activity.sec - live.sec : null };
  }
  if (live) return { finishSec: live.sec, source: live.source, deltaToLiveSec: 0 };
  return { finishSec: null, source: null, deltaToLiveSec: null };
}

/** Finishers by time (ties: bib, then name), then everyone without a time by name. */
export function orderResults(rows: RunnerResult[]): RunnerResult[] {
  return [...rows].sort((a, b) => {
    if (a.finishSec !== null && b.finishSec !== null) return a.finishSec - b.finishSec || String(a.bib ?? '').localeCompare(String(b.bib ?? '')) || a.name.localeCompare(b.name);
    if (a.finishSec !== null) return -1;
    if (b.finishSec !== null) return 1;
    return a.name.localeCompare(b.name);
  });
}

function activitySource(r: { garmin_activity_id?: unknown; strava_activity_id?: unknown }): 'garmin' | 'strava' | null {
  if (r.garmin_activity_id !== null && r.garmin_activity_id !== undefined && Number(r.garmin_activity_id) > 0) return 'garmin';
  if (r.strava_activity_id !== null && r.strava_activity_id !== undefined && String(r.strava_activity_id) !== '') return 'strava';
  return null;
}

async function readActivities(db: Db, ids: string[], date: string): Promise<ActivityRow[]> {
  if (!ids.length) return [];
  // start_time is the runner's local wall clock; take a ±1 day net and match the day exactly below.
  const from = `${addDaysToDateStr(date, -1)}T00:00:00`;
  const to = `${addDaysToDateStr(date, 1)}T23:59:59`;
  const cols = 'id, athlete_id, start_time, distance, duration, garmin_activity_id, strava_activity_id';
  const run = (c: string) => db.from('athlete_activities').select(c).in('athlete_id', ids).or(RUNS_ONLY_OR)
    .gte('start_time', from).lte('start_time', to).limit(1000);
  const first = await run(`${cols}, elapsed_duration`);
  if (!first.error) return (first.data || []) as unknown as ActivityRow[];
  // 166 not applied: moving time only.
  if (isMissingColumn(first.error, 'elapsed_duration')) {
    const second = await run(cols);
    if (!second.error) return (second.data || []) as unknown as ActivityRow[];
    throw new Error(`race results: athlete_activities read failed: ${second.error.message}`);
  }
  // Q29-4: a failed read is not "no activity" — that silently drops every Garmin/Strava time.
  throw new Error(`race results: athlete_activities read failed: ${first.error.message}`);
}

/**
 * Results for one race event. Opted-out runners are absent (as on the board), except the viewer's
 * own row. `date` is the event's calendar date (events.date, YYYY-MM-DD). `viewer`: runs marked "רק אני" are left out for them
 * (`only_me_everywhere`, off); the times of the race itself stay.
 */
export async function loadRaceResults(db: Db, eventId: string, viewerId: string | null, viewer?: OnlyMeViewer): Promise<{ date: string | null; runners: RunnerResult[]; missing?: ['marks'] }> {
  const [evRes, entriesRes, splitsRes] = await Promise.all([
    db.from('events').select('date').eq('id', eventId).maybeSingle(),
    db.from('race_entries').select('athlete_id, bib, goal_sec, live_opt_out').eq('event_id', eventId),
    db.from('race_splits').select('athlete_id, point, elapsed_sec, source').eq('event_id', eventId),
  ]);
  const failed = [evRes, entriesRes, splitsRes].find((r) => r.error);
  if (failed?.error) throw new Error(`race results read failed: ${failed.error.message}`);
  const ev = evRes.data as { date: string | null } | null;
  const entries = entriesRes.data as EntryRow[] | null;
  const splitRows = splitsRes.data as SplitRow[] | null;
  const date: string | null = ev?.date ? String(ev.date).slice(0, 10) : null;
  const visible = ((entries || []) as EntryRow[]).filter((e) => !e.live_opt_out || String(e.athlete_id) === viewerId);
  const ids = visible.map((e) => String(e.athlete_id));
  const [{ data: people, error: peopleErr }, read] = await Promise.all([
    ids.length ? db.from('athletes').select('id, name').in('id', ids) : Promise.resolve({ data: [] as PersonRow[], error: null }),
    date ? readActivities(db, ids, date) : Promise.resolve([] as ActivityRow[]),
  ]);
  if (peopleErr) throw new Error(`race results: athletes read failed: ${peopleErr.message}`);
  let unread = false as boolean;
  const acts = viewer
    ? await withoutOnlyMeRuns(db, viewer, read, (a) => ({ id: String(a.id), athlete_id: String(a.athlete_id), start_time: String(a.start_time), distance: Number(a.distance) || 0, duration: Number(a.duration) || 0 }), () => { unread = true; })
    : read;
  const nameOf = new Map(((people || []) as PersonRow[]).map((p) => [String(p.id), String(p.name ?? '')]));
  const runners = visible.map((e): RunnerResult => {
    const id = String(e.athlete_id);
    const mine = ((splitRows || []) as SplitRow[]).filter((r) => String(r.athlete_id) === id);
    const splits = cleanSplits(mine.map((r) => ({ point: r.point, elapsedSec: r.elapsed_sec })));
    const fin = mine.find((r) => r.point === 'finish' && Number(r.elapsed_sec) > 0);
    const live = fin ? { sec: Math.round(Number(fin.elapsed_sec)), source: fin.source as LiveSource } : null;
    const cands: ActivityCandidate[] = acts
      .filter((a) => String(a.athlete_id) === id && date && activityLocalDateStr(String(a.start_time)) === date)
      .map((a) => ({ a, source: activitySource(a) }))
      .filter((x): x is { a: ActivityRow; source: 'garmin' | 'strava' } => !!x.source)
      .map(({ a, source }) => ({
        id: String(a.id), source, distanceM: Number(a.distance) || 0, startTime: String(a.start_time),
        sec: Math.round(Number(a.elapsed_duration) > 0 ? Number(a.elapsed_duration) : Number(a.duration) || 0),
      }));
    const act = pickActivity(cands);
    return {
      athleteId: id,
      name: nameOf.get(id) ?? '',
      bib: e.bib ?? null,
      goalSec: e.goal_sec ?? null,
      live,
      activity: act ? { sec: act.sec, source: act.source, activityId: act.id, distanceM: act.distanceM } : null,
      splits,
      ...reconcile(live, act),
    };
  });
  return { date, runners: orderResults(runners), ...(unread && { missing: ['marks'] as ['marks'] }) };
}
