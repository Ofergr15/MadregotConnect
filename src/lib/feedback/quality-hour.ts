import { notPausedToday } from '@/lib/athletes/away-server';
import type { createServerClient } from '@/lib/supabase/server';
import { isOnlineTrainee } from '@/lib/academy/online';
import { isOnlineByRule, TRACK_RULE_COLS, trackFromFormOn, type TrackRow } from '@/lib/academy/track-rule';
import { isRunType } from '@/lib/activities/sport';
import { normalizeAvailability } from '@/lib/coach/attention';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { MATCH_FIRST_MS } from '@/lib/plans/match-then-ask';
import { ensureMatchedWorkout } from '@/lib/plans/matched-workout';
import { publishedForRunner } from '@/lib/plans/published-week';
import { satelliteIds } from '@/lib/plan-execution/satellite';
import { isMarkedWorkout } from '@/lib/plans/marked-workout';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { PUSH_AT } from '@/lib/quality-session/model';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { movedSessions } from '@/lib/watch/moved-sessions';
import { withTimeout } from '@/lib/with-timeout';
import { feedbackKeysOf } from './keys';
import { promptHistory } from './prompts-server';
import { shouldAskFeedback } from './prompt-rules';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * Item 159, `feedback_quality_hour`: "how was it?" only after a workout the coach marked in the plan (`important`,
 * lib/plans/marked-workout.ts), a long run too when it is marked, and only to somebody who ran it. No mark, or a week from
 * before the marks: no question.
 *
 *  - Arrived before 07:30, yesterday's too: asked at 07:30, today's first (./quality-hour-tick.ts). Later: when it arrives. 22:00-07:00: no push, the
 *    card stays, as for everybody (./prompt-rules.ts, which also keeps one a day, two skips, injured and paused).
 *  - "Ran it" = the match the run's grade goes by. Nothing new is guessed here.
 *  - Online trainees are not asked (isOnlineTrainee, lib/academy/online.ts).
 *  - A session a coach moved for one runner counts on the day it was moved to.
 *  - A run is taken in `feedback_prompts` (unique per runner and run) BEFORE the push, so two runs of the job ask once.
 *  - A read that failed asks nobody: the run waits for the next five minutes, and from 22:00 for the next morning.
 */

type Db = ReturnType<typeof createServerClient>;
interface Run { id: string; garmin_activity_id: number; strava_activity_id?: number | null; distance: number; start_time: string; activity_type: string | null; duration: number | null }

/** `held` of a run that waits for its question. */
export const WAITS = 'quality_hour';
/** What a marked workout counts as, a long run too: the coach asked for it, so its length decides nothing. */
const ASKED_AS = 'quality' as const;
/** More recordings than this in one day are not all looked at. */
const MAX_RUNS = 4;

interface Planned { workout: ParsedWorkout; /** The day the plan has it on. */ date: string }

/** Is this run, on this day, a workout the coach marked? By the match the run's grade goes by. Throws when not known. */
async function isMarkedRun(db: Db, athleteId: string, runId: string, dateStr: string): Promise<boolean> {
  const matched = await ensureMatchedWorkout(db, runId, athleteId);
  if (!matched) return false;
  const { data, error } = await db.from('weekly_plans')
    .select('id, week_start_date, parsed_workouts, status, athlete_id, created_at').eq('id', matched.weeklyPlanId).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const [plan] = await publishedForRunner(db, [data as { id: string; week_start_date: string; parsed_workouts: unknown; status: string; athlete_id: string | null; created_at: string }], athleteId);
  const workout = plan && workoutPlanForGroup(plan.parsed_workouts, matched.groupNumber)?.workouts.find((w) => w.workoutKey === matched.workoutKey);
  if (!workout || !isMarkedWorkout(workout)) return false;
  const week = plan.week_start_date.slice(0, 10);
  return (await dayOf(db, athleteId, matched.weeklyPlanId, week, { workout, date: planDayKey(week, workout.dayOfWeek) })) === dateStr;
}

/** The day the session is on for this runner: where a coach moved it, else the plan's day. */
async function dayOf(db: Db, athleteId: string, planId: string, week: string, session: Planned): Promise<string> {
  for (const provider of ['garmin', 'apple'] as const) {
    const moved = await movedSessions(db, { athleteId, planId, week, provider, planned: [session.workout] })
      .catch((err) => { if (provider === 'apple' && isMissingColumn(err)) return null; throw err; });
    if (!moved?.rows.size) continue;
    const { data, error } = await db.from('workout_deliveries').select('workout_date').in('id', [...moved.rows]);
    if (error) throw error;
    const day = (data as Array<{ workout_date: string }> | null)?.[0]?.workout_date;
    if (day) return day.slice(0, 10);
  }
  return session.date;
}

async function isOnline(db: Db, athleteId: string): Promise<boolean> {
  const byForm = await trackFromFormOn(db);
  const { data, error } = await db.from('athletes').select(`is_academy, academy_track${byForm ? `, ${TRACK_RULE_COLS}` : ''}`).eq('id', athleteId).maybeSingle();
  if (error && isMissingColumn(error, 'academy_track')) return false; // before migration 411 nobody is online
  if (error) throw error;
  return (byForm ? isOnlineByRule : isOnlineTrainee)(data as unknown as TrackRow | null);
}

/** The run's own number and, once a Strava run became the watch's, the one it had before. A row or an answer can be under either. */
const keysOf = (run: Run) => feedbackKeysOf(run).map(String);

/**
 * Writes the run's row, or takes the one that waits, which then goes by the number the run has now. False: somebody else
 * has it, or it was already decided, under either number. After `until` it takes nothing and throws.
 */
async function take(db: Db, athleteId: string, run: Run, row: Record<string, unknown>, until = Infinity): Promise<boolean> {
  const activityId = String(run.garmin_activity_id);
  for (let turn = 0; turn < 2; turn++) {
    const { data, error } = await db.from('feedback_prompts').select('id, activity_id, held, answered_at').eq('athlete_id', athleteId).in('activity_id', keysOf(run));
    if (error) throw error;
    const had = (data || []) as Array<{ id: string; activity_id: string; held: string | null; answered_at: string | null }>;
    if (had.some((r) => r.held !== WAITS || r.answered_at)) return false;
    if (had.length && row.held === WAITS) return false;
    if (Date.now() >= until) throw new Error('no time left to ask');
    const mine = had.find((r) => r.activity_id === activityId) ?? had[0];
    if (mine) {
      const { data: taken, error: updateError } = await db.from('feedback_prompts').update({ ...row, activity_id: activityId })
        .eq('id', mine.id).eq('held', WAITS).is('answered_at', null).select('id');
      if (updateError) throw updateError;
      return !!taken?.length;
    }
    const { error: insertError } = await db.from('feedback_prompts').insert({ athlete_id: athleteId, activity_id: activityId, ...row });
    if (!insertError) return true;
    if (insertError.code !== '23505') throw insertError;
  }
  return false;
}

/** This run waits for the next time the job runs in the asking hours. */
export const waitForQuestion = (db: Db, athleteId: string, run: Run) =>
  take(db, athleteId, run, { planned_kind: null, mode: 'none', pushed: false, pushed_on: null, held: WAITS });

/** A run that was taken and is not asked about now, for the row of the day could not be written: it waits again, unless it was answered. */
export async function askAgain(db: Db, athleteId: string, run: Run): Promise<void> {
  const { error } = await db.from('feedback_prompts').update({ planned_kind: null, mode: 'none', pushed: false, pushed_on: null, held: WAITS })
    .eq('athlete_id', athleteId).eq('activity_id', String(run.garmin_activity_id)).eq('pushed', true).is('held', null).is('answered_at', null).is('dismissed_at', null);
  if (error) noteSwallowed('feedback.quality-hour.again', error); // its card is what is left of it
}

/** Did they say how it was already, by themselves? An answer taken back is one too. */
async function answered(db: Db, athleteId: string, run: Run): Promise<boolean> {
  const { data, error } = await db.from('workout_feedback').select('id').eq('athlete_id', athleteId).in('garmin_activity_id', feedbackKeysOf(run)).limit(1);
  if (error) throw error;
  return !!data?.length;
}

/** What still waits of these runs, one day's, is not asked about. Another day's run waits on. */
async function closeWaiting(db: Db, athleteId: string, runs: Run[]): Promise<void> {
  const { error } = await db.from('feedback_prompts').update({ held: 'not_marked' }).eq('athlete_id', athleteId).eq('held', WAITS)
    .in('activity_id', runs.flatMap(keysOf));
  if (error) throw error;
}

/**
 * The run to ask about now, already taken: the caller only sends. Null: nobody is asked now. `runs`: the day's
 * recordings, the likeliest first. `until`: the job's time (./quality-hour-tick.ts); a run not taken by then waits.
 */
export async function qualityRunToAsk<T extends Run>(
  db: Db, o: { athleteId: string; dateStr: string; runs: T[]; now?: Date; until?: number },
): Promise<T | null> {
  const now = o.now ?? new Date();
  const until = o.until ?? Infinity;
  const today = israelToday(now);
  const runs = o.runs.filter((r) => isRunType(r.activity_type)).slice(0, MAX_RUNS);
  // A run of long ago (an import) is not this morning's.
  if (!runs.length || o.dateStr > today || o.dateStr < addDaysToDateStr(today, -1)) return null;
  const { hour, minute } = israelNow(now);
  try {
    if (await isOnline(db, o.athleteId)) { await closeWaiting(db, o.athleteId, o.runs); return null; }
    if (hour * 60 + minute < PUSH_AT) { await waitForQuestion(db, o.athleteId, runs[0]); return null; }

    const besides = await satelliteIds(db, runs.map((r) => ({ ...r, athlete_id: o.athleteId })));
    // All of them within one limit. Not known by then: nothing is taken yet, and the run waits (below).
    const run = await withTimeout((async (): Promise<T | null> => {
      for (const r of runs) if (!besides.has(r.id) && await isMarkedRun(db, o.athleteId, r.id, o.dateStr)) return r;
      return null;
    })(), Math.max(0, Math.min(MATCH_FIRST_MS, until - Date.now())), 'match for the question');
    if (!run || await answered(db, o.athleteId, run)) { await closeWaiting(db, o.athleteId, o.runs); return null; }

    const [{ data: a, error }, history] = await Promise.all([
      db.from('athletes').select('availability').eq('id', o.athleteId).maybeSingle(),
      promptHistory(db, o.athleteId, { orThrow: true }),
    ]);
    if (error) throw error;
    const activityId = String(run.garmin_activity_id);
    // A break with days ends by itself. Not read: as it is stored.
    const stored = normalizeAvailability((a as { availability?: string | null } | null)?.availability);
    const over = stored === 'paused' && !!(await notPausedToday(db as never, [o.athleteId], today))?.has(o.athleteId);
    const decision = shouldAskFeedback(
      { activityId, distanceKm: (run.distance ?? 0) / 1000 }, { kind: ASKED_AS }, history,
      { now, israelHour: hour, israelDate: today, availability: over ? 'active' : stored },
    );
    const mine = await take(db, o.athleteId, run, {
      planned_kind: ASKED_AS, mode: decision.mode, pushed: decision.push, pushed_on: decision.push ? today : null, held: decision.held ?? null,
    }, until);
    await closeWaiting(db, o.athleteId, o.runs).catch((err) => noteSwallowed('feedback.quality-hour.rest', err));
    return mine && decision.push ? run : null;
  } catch (err) {
    noteSwallowed('feedback.quality-hour', err);
    await waitForQuestion(db, o.athleteId, runs[0]).catch((e) => noteSwallowed('feedback.quality-hour.wait', e));
    return null;
  }
}
