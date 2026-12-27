import type { createServerClient } from '@/lib/supabase/server';
import { keptCopies } from '@/lib/academy/twins';
import { resolveClubScope } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { activityLocalDateStr, addDaysToDateStr, israelToday } from '@/lib/utils';
import { DAY_LATE_FROM } from './grade-dates';
import { readRunMatches, recordingsAround, type RunMatch, type RunOfDay } from './run-match';

/**
 * Row 90: Saturday's workout done on Sunday is Saturday's. Sunday starts the next plan week, so it was missed there and
 * graded here against another workout. One day late at most, and only a run started from that workout on the watch: the
 * matcher (plans/match-athlete-activities.ts) ties it to the week before, and every screen reads that tie from here.
 */
type Db = ReturnType<typeof createServerClient>;
/** Run id → the plan week (Sunday) it is Saturday's of. */
export type LateRuns = Map<string, string>;

const SATURDAY = 'day-6-';
/** The watch itself named the workout. */
export const WATCH_METHODS = ['garmin_workout', 'apple_workout'];
export const isSaturdayKey = (key: string | null | undefined): boolean => !!key?.startsWith(SATURDAY);
export const isSunday = (date: string): boolean => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;

/**
 * The first day it is for, or null = off. The switch is asked only from the day before it in Israel, for a runner whose Sunday
 * begins earlier: until then nothing is read and nothing can fail. Not read throws, as in lateRuns: taken for "off", a run would lose its Saturday and its grade.
 */
export async function dayLateSince(db: Db): Promise<string | null> {
  if (!DAY_LATE_FROM || addDaysToDateStr(israelToday(), 1) < DAY_LATE_FROM) return null;
  const { rows, failed } = await readEnablementRows(['athlete_saturday_run_on_sunday'], db);
  if (failed) throw new Error('the switch athlete_saturday_run_on_sunday could not be read');
  return resolveClubScope('athlete_saturday_run_on_sunday', rows ?? []) ? DAY_LATE_FROM : null;
}

/** By the kept recording. The kept one's own row comes first, else the first by id. `week`: the plan week of the match made by hand. */
interface LateFound { tiedOn: Map<string, string>; overruled: Map<string, { on: string; week: string | undefined }> }

/**
 * Which of these runs are Saturday's. `copies`: recordings that were dropped, each with the one kept in its place
 * (academy/twins.ts); `runs` has them too, for the tie may be on either. What a person said of any of them stands.
 * `found`: filled with the recording each run is tied on, and with the runs whose tie to Saturday a person overruled.
 * Asked only for Sundays from the first day on. Not read throws: the run would be graded by another workout.
 */
export async function lateRuns(db: Db, since: string | null, runs: Array<{ id: string; start_time: string }>, copies: Map<string, string> = new Map(), found?: LateFound): Promise<LateRuns> {
  const out: LateRuns = new Map();
  if (!since) return out;
  const dates = new Map(runs.map((r) => [r.id, activityLocalDateStr(r.start_time)]).filter(([, d]) => d >= since && isSunday(d)) as Array<[string, string]>);
  const ids = [...dates.keys()];
  const ties: Array<{ activity_id: string; weekly_plan_id: string; workout_key: string; match_method: string }> = [];
  const byHand = new Map<string, (typeof ties)[number]>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('activity_plan_matches').select('activity_id, weekly_plan_id, workout_key, match_method')
      .in('activity_id', ids.slice(i, i + 200)).in('match_method', [...WATCH_METHODS, 'manual']).order('activity_id');
    if (error) throw error;
    for (const m of (data || []) as typeof ties) {
      const run = copies.get(m.activity_id) ?? m.activity_id;
      if (m.match_method === 'manual') { if (m.activity_id === run || !byHand.has(run)) byHand.set(run, m); }
      else if (isSaturdayKey(m.workout_key)) ties.push(m);
    }
  }
  if (!ties.length) return out;
  const { data, error } = await db.from('weekly_plans').select('id, week_start_date').in('id', [...new Set([...ties, ...byHand.values()].map((m) => m.weekly_plan_id))]);
  if (error) throw error;
  const weekOf = new Map(((data || []) as Array<{ id: string; week_start_date: string }>).map((p) => [p.id, String(p.week_start_date).slice(0, 10)]));
  for (const m of ties) {
    const week = weekOf.get(m.weekly_plan_id), run = copies.get(m.activity_id) ?? m.activity_id;
    if (!week || addDaysToDateStr(week, 7) !== dates.get(m.activity_id)) continue;
    const hand = byHand.get(run);
    if (hand) { found?.overruled.set(run, { on: hand.activity_id, week: weekOf.get(hand.weekly_plan_id) }); continue; }
    out.set(run, week);
    if (m.activity_id === run || !found?.tiedOn.has(run)) found?.tiedOn.set(run, m.activity_id);
  }
  return out;
}

/** What one such run is graded by: the plan week, the match, and the recording that match is on. */
export interface LateGrade { week: string; match: RunMatch; on: string }

/**
 * The same for grading single runs. Any recording of a run that is Saturday's, kept or dropped, is graded by the one match that
 * says Saturday, whichever recording has it. Without that match in hand a run is not here: the week before alone would leave it to
 * the weekday, and that is last week's Sunday. The copies are looked for here.
 * A run a person matched by hand while a recording of it still has the watch's tie is here too, with the match made by hand: the
 * old tie's key would be looked up in the new week, and that is the coming Saturday.
 */
export async function lateGrades(db: Db, since: string | null, runs: RunOfDay[]): Promise<Map<string, LateGrade>> {
  const out = new Map<string, LateGrade>();
  if (!since) return out;
  const sundays = runs.filter((r) => { const d = activityLocalDateStr(r.start_time); return d >= since && isSunday(d); });
  if (!sundays.length) return out;
  const rows = await recordingsAround(db, sundays), copies = keptCopies(rows);
  const found: LateFound = { tiedOn: new Map(), overruled: new Map() };
  const late = await lateRuns(db, since, rows, copies, found);
  if (!late.size && !found.overruled.size) return out;
  const keptOf = (id: string) => copies.get(id) ?? id;
  const asked = new Set(sundays.map((r) => keptOf(r.id)));
  const recordings = rows.map((r) => r.id).filter((id) => asked.has(keptOf(id)));
  const matches = await readRunMatches(db, recordings);
  for (const { id, start_time } of sundays) {
    const run = keptOf(id), hand = found.overruled.get(run), on = hand?.on ?? found.tiedOn.get(run), match = on ? matches.get(on) : undefined;
    if (!on || !match || (!hand && !isSaturdayKey(match.workoutKey))) continue;
    const day = activityLocalDateStr(start_time);
    // By hand it may be last week's Saturday too: then its key is of that week.
    const week = hand ? (hand.week === addDaysToDateStr(day, -7) ? hand.week : day) : late.get(run);
    if (!week) continue;
    // What the runner said of the pack, on whichever recording: the match's own first, then the kept one's.
    const said = [on, run, ...recordings.filter((x) => keptOf(x) === run)].map((x) => matches.get(x)?.ranLane).find((lane) => lane != null) ?? null;
    out.set(id, { week, on, match: { ...match, ranLane: said } });
  }
  return out;
}

/** One runner's runs of a plan week, for grading: Saturday's run of the week before is not here, and this week's own is. */
export function runsOfWeek<T extends { id: string; date: string }>(acts: T[], week: string, late: LateRuns): T[] {
  const end = addDaysToDateStr(week, 6);
  return acts.filter((a) => (late.get(a.id) ?? (a.date >= week && a.date <= end ? week : null)) === week);
}
