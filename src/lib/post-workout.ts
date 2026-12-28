import { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete } from '@/lib/push';
import { postWorkoutPromptCopy } from '@/lib/notifications/copy';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { resolveExecutionVerdict } from '@/lib/plan-execution/resolve';
import { runPageScore } from '@/lib/plan-execution/run-page-score';
import { paceBandTolerancesForActivities } from '@/lib/pace-band/server';
import { getPlanWeekStart } from '@/lib/utils';
import { mainOfDay, ownDayWorkouts, workoutKeysOf } from '@/lib/plans/run-workout';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';
import { COACH_ID } from '@/lib/constants';
import { pickPlan, planRowsFilter, rowsForReader } from '@/lib/plans/scope';
import { clubWeekRuleOn, withoutClubWeeksNotTheirs } from '@/lib/plans/club-week';
import { plansForRunner } from '@/lib/plans/given-plan';
import { publishedForRunner } from '@/lib/plans/published-week';
import { ownPlanRowsCount, withoutOwnRows, YouthNotRead, youthPlanReader } from '@/lib/plans/scope-server';
import { featureKnown } from '@/lib/features/server';
import { evaluateFeedbackPrompt } from '@/lib/feedback/prompts-server';
import { askAgain, qualityRunToAsk, waitForQuestion } from '@/lib/feedback/quality-hour';
import { customQuestion } from '@/lib/feedback/question-store';
import { MATCH_FIRST_MS } from '@/lib/plans/match-then-ask';
import { withTimeout } from '@/lib/with-timeout';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { tickLedger } from '@/lib/cron/tick-ledger';
import { ledgerId } from '@/lib/feedback/pain-alert-ledger';
import { isRunType } from '@/lib/activities/sport';

// Activities recorded within this many ms of each other are treated as one
// session (e.g. a watch auto-splitting a long run around a pause, or a
// separate short warmup/cooldown recording right before/after the main set) —
// generous enough to bridge a real gap without merging an unrelated later run.
const CLUSTER_GAP_MS = 90 * 60 * 1000;

interface Act { id: string; garmin_activity_id: number; strava_activity_id?: number | null; distance: number; activity_type: string | null; start_time: string; duration: number | null }

/**
 * The planned distance/type for one specific date, or null (rest day / no plan
 * loaded). With an athlete, their own academy week wins over the club plan
 * (lib/plans/scope.ts); without one, only the club plan is read. A youth, or a trainee
 * with no pack when the week started, has only their own week (lib/plans/club-week.ts; not a week before that rule).
 * A failed plan read is null too (the feedback push must still go out), unless
 * `throwOnError`: then it throws, for a caller that shows "no plan" to a person. A week that was taken back or
 * never sent is no plan (lib/plans/given-plan.ts), also when the push picks the run it asks about: there a draft
 * over a sent week is the copy that was sent (lib/plans/published-week.ts).
 * `mainOnly`: on a day whose two workouts are told apart, only the main one, with the keys of its parts.
 */
export async function planTargetForDate(dateStr: string, athleteId?: string | null, opts: { throwOnError?: boolean; mainOnly?: boolean } = {}): Promise<{ min: number; max: number; type: string; written?: true; keys?: string[] } | null> {
  const supabase = createServerClient();
  const weekStart = getPlanWeekStart(new Date(`${dateStr}T12:00:00`));
  const [{ data: rowsRaw, error }, ownCounts, youth] = await Promise.all([
    supabase
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, status, athlete_id, created_at')
      .eq('coach_id', COACH_ID)
      .or(planRowsFilter(athleteId))
      .eq('week_start_date', weekStart)
      .order('created_at', { ascending: true }),
    ownPlanRowsCount(athleteId),
    youthPlanReader(athleteId),
  ]);
  if (error && opts.throwOnError) throw error;
  if (error) noteSwallowed('post-workout.plan', error);
  let rows = rowsForReader(withoutOwnRows(rowsRaw, ownCounts), athleteId, clubWeekRuleOn(weekStart) && youth !== false);
  // Whose the club's week is, not read: an error to a person, and for the push no plan to measure by.
  rows = await withoutClubWeeksNotTheirs(supabase, athleteId, rows)
    .catch((err) => { if (opts.throwOnError) throw err; return rows.filter((r) => r.athlete_id); });
  rows = opts.throwOnError ? await plansForRunner(supabase, rows, athleteId)
    : await publishedForRunner(supabase, rows, athleteId).catch((err) => { noteSwallowed('post-workout.plan', err); return []; });
  const plan = pickPlan(rows, athleteId);
  // Not known whether they are a youth, and no week of their own: not "no plan".
  if (!plan && youth === null && clubWeekRuleOn(weekStart) && opts.throwOnError) throw new YouthNotRead();
  if (!plan?.parsed_workouts) return null;

  const dow = new Date(`${dateStr}T12:00:00`).getDay();
  const apart = opts.mainOnly ? ownDayWorkouts(plan, dateStr) : null;
  const main = apart && mainOfDay(apart.sessions);
  const day = buildWeekBreakdown(apart && main ? apart.weekWith(main) : plan.parsed_workouts).dailyDistances.find(d => d.dayOfWeek === dow);
  if (!day || day.max <= 0) return null;
  return { min: day.min, max: day.max, type: day.type, ...(day.written ? { written: true as const } : {}),
    ...(main ? { keys: main.flatMap(w => w.workoutKey ?? []) } : {}) };
}

/**
 * Groups same-day activities by start-time proximity (see CLUSTER_GAP_MS),
 * treating a run recorded as several separate Garmin entries close together
 * as one training session — needed because "which single activity is
 * longest" doesn't know a warmup/main-set/cooldown split even happened.
 */
function clusterByTime(acts: Act[]): Act[][] {
  const sorted = [...acts].sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
  const clusters: Act[][] = [];
  // The latest end in the current cluster, not the last activity's: a short recording
  // inside a long one ends first, and would cut the cooldown off the session.
  let clusterEnd = -Infinity;
  for (const a of sorted) {
    const start = new Date(a.start_time).getTime();
    const end = start + (a.duration || 0) * 1000;
    const last = clusters[clusters.length - 1];
    if (last && start - clusterEnd <= CLUSTER_GAP_MS) {
      last.push(a);
      clusterEnd = Math.max(clusterEnd, end);
    } else {
      clusters.push([a]);
      clusterEnd = end;
    }
  }
  return clusters;
}

/** The activity to link the feedback prompt to — longest-by-distance among ALL
 *  of a day's activities when there's no plan to validate against (rest day,
 *  no plan pushed yet); otherwise the longest activity within whichever
 *  time-clustered session's total distance best matches what was actually
 *  planned for that day, so an unrelated longer run later the same day can't
 *  outrank the real (but shorter, or split across recordings) planned session.
 *  On a day with two workouts told apart it is the main one's run: the one matched to it, else the nearest to its
 *  own distance, not to both together. */
async function pickMainActivity(acts: Act[], dateStr: string, athleteId: string): Promise<Act> {
  if (acts.length === 1) return acts[0];

  const target = await planTargetForDate(dateStr, athleteId, { mainOnly: true });
  if (!target) {
    return acts.reduce((a, b) => ((b.distance ?? 0) > (a.distance ?? 0) ? b : a));
  }

  if (target.keys) {
    const keyOf = await workoutKeysOf(createServerClient(), acts.map((a) => a.id));
    const its = acts.filter((a) => target.keys!.includes(keyOf.get(a.id) ?? ''));
    if (its.length) return its.reduce((a, b) => ((b.distance ?? 0) > (a.distance ?? 0) ? b : a));
  }

  const targetMid = (target.min + target.max) / 2;
  const clusters = clusterByTime(acts);
  let bestCluster = clusters[0];
  let bestDiff = Infinity;
  for (const cluster of clusters) {
    const sumKm = cluster.reduce((sum, a) => sum + (a.distance || 0), 0) / 1000;
    const diff = Math.abs(sumKm - targetMid);
    if (diff < bestDiff) { bestDiff = diff; bestCluster = cluster; }
  }
  return bestCluster.reduce((a, b) => ((b.distance ?? 0) > (a.distance ?? 0) ? b : a));
}

/** What the grade gets when the job's time (`until`) is over: the run is taken, so its push goes, with the grade if it is quick. */
const GRADE_AT_LEAST_MS = 2_000;

/**
 * The plan-vs-execution grade to put in the push, or null.
 *
 * Best-effort by design: this runs inside a sync route, and a run that can't be
 * graded (no plan matched, an unparseable workout, a missing table) has to send
 * the plain prompt rather than no prompt. Note the sync calls this BEFORE
 * matchAthleteActivities (after it with `question_after_match`, lib/plans/match-then-ask), so `resolveExecutionVerdict` is doing the matching
 * itself here — and its result is persisted, so the screen the push opens reads
 * the same match rather than recomputing a different one.
 *
 * The number is the one the run's page shows (run-page-score), not this verdict's own: the page grades by the
 * watch's steps and the stream, has no score for an easy run, and lowers a run that was cut short. A push that
 * said "92%" over a page saying "done" or "61%" was wrong either way, so without the page's own number there is none.
 */
async function gradeForPush(
  activityId: string,
  until = Infinity,
): Promise<{ score: number; direction: string } | null> {
  try { return await withTimeout(readGrade(activityId), Math.min(MATCH_FIRST_MS, Math.max(GRADE_AT_LEAST_MS, until - Date.now())), 'grade for the question'); } catch (err) {
    // Without a grade the question still goes, and the sync goes on.
    noteSwallowed('post-workout.grade', err);
    return null;
  }
}

async function readGrade(activityId: string): Promise<{ score: number; direction: string } | null> {
  const supabase = createServerClient();
  const { tolerances } = await loadAcademySettings();
  // Per run's athlete while `pace_band_setting` is on; the club's tolerances otherwise.
  const verdict = await resolveExecutionVerdict(supabase, activityId, await paceBandTolerancesForActivities(supabase, tolerances, [activityId]));
  if (!verdict || verdict.status !== 'graded' || verdict.score == null) return null;
  if (verdict.direction === 'unknown') return null;
  return runPageScore(supabase, activityId);
}

/**
 * Sends (at most once per athlete per calendar day) the post-workout feedback
 * prompt for the day's MAIN workout, queried fresh from the DB rather than
 * scoped to whichever sync call happens to be running.
 *
 * Previously each of garmin/sync-activities, strava/sync-activities, and the
 * per-call "which activity is newest" logic only ever considered the
 * activities newly inserted by THAT ONE call — syncing twice in a day (a
 * manual sync mid-run, then again after finishing; or Garmin + a later
 * Strava/manual entry) could fire the prompt twice, and/or point it at
 * whichever call happened to see the longer activity. A shared ledger row
 * (kind 'post_workout_prompt_ledger', reusing the app's #ledger: idempotency
 * convention) makes this fire exactly once regardless of how many sync calls
 * happen.
 *
 * Picking WHICH activity is "main" also isn't just "longest wins" anymore —
 * see pickMainActivity: it cross-checks the club's plan for that date (type +
 * distance target) and groups same-day activities by how close together in
 * time they were recorded, so a quality session split across several Garmin
 * recordings (or one unrelated longer run later the same day) doesn't throw
 * off which one actually matches what was planned.
 *
 * `dateStr` should be the LOCAL date-part of the activity that triggered this
 * check (start_time is already stored as the provider's own local wall-clock
 * — see CLAUDE.md — so no timezone conversion is needed here).
 *
 * `until`: after it no new question is begun, for a job with one limit for everybody (lib/feedback/quality-hour-tick.ts).
 */
export async function notifyMainWorkoutFeedback(opts: { athleteId: string; dateStr: string; now?: Date; until?: number }): Promise<void> {
  try {
    const supabase = createServerClient();
    const until = opts.until ?? Infinity;
    // A caller may hand over a whole timestamp ("2026-07-12 06:01:40" or with a T);
    // the ledger and the day query both need the bare day.
    const dateStr = opts.dateStr.slice(0, 10);
    const tag = `postWorkoutPrompt:${opts.athleteId}:${dateStr}`;

    const { count, error: ledgerError } = await supabase
      .from('scheduled_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('kind', 'post_workout_prompt_ledger')
      .eq('url', `#ledger:${tag}`);
    if ((count || 0) > 0) return; // already prompted for this athlete+day

    const { data: acts } = await supabase
      .from('athlete_activities')
      .select('id, garmin_activity_id, strava_activity_id, distance, activity_type, start_time, duration')
      .eq('athlete_id', opts.athleteId)
      .gte('start_time', `${dateStr}T00:00:00`)
      .lt('start_time', `${dateStr}T23:59:59.999`);
    if (!acts || acts.length === 0) return;

    let main = await pickMainActivity(acts as Act[], dateStr, opts.athleteId);
    let km = main.distance > 0 ? Math.round((main.distance / 1000) * 10) / 10 : null;

    // Gated rollout (feature_enablements, migration 191): for an athlete with
    // feedback_pain ON, the new rule set decides (lib/feedback/prompt-rules.ts) —
    // quality / long ≥ 18 km push, easy 1-in-4 quiet card, caps, mute, quiet hours,
    // nothing while injured or paused. The card in פיד/השבוע reads the same row.
    // Everyone else keeps the existing one push per day, without the question: their app shows none.
    const pain = await featureKnown('feedback_pain', opts.athleteId, supabase);
    const asks = pain === true;
    let question: string | null = null;
    const byMark = pain === false ? false : await featureKnown('feedback_quality_hour', opts.athleteId, supabase);
    if (byMark === null) { noteSwallowed('post-workout.by-mark', new Error('feedback_quality_hour was not read')); return; } // the old rule would ask about any run
    if (Date.now() >= until) return; // the run waits as it did
    if (ledgerError) {
      // Not known whether they were asked today: not asked now, rather than twice. A run of `feedback_quality_hour` waits for the
      // job, five minutes later; any other is asked about by the next sync that stores a run of that day.
      noteSwallowed('post-workout.ledger', ledgerError);
      if (byMark) await waitForQuestion(supabase, opts.athleteId, main);
      return;
    }
    if (byMark && !asks) {
      // Not known whether they are asked. The push without a question would also use up the day: the run waits for the job.
      noteSwallowed('post-workout.by-mark', new Error('feedback_pain was not read'));
      await waitForQuestion(supabase, opts.athleteId, main);
      return;
    }
    if (byMark) {
      // Only a workout the coach marked, from 07:30. Whatever it answers is already written: the run is taken before the push.
      const run = await qualityRunToAsk(supabase, { athleteId: opts.athleteId, dateStr, runs: [main, ...(acts as Act[]).filter((a) => a !== main)], now: opts.now, until });
      if (!run) return;
      main = run;
      question = await customQuestion(supabase, opts.athleteId);
      km = run.distance > 0 ? Math.round((run.distance / 1000) * 10) / 10 : null;
    } else if (asks) {
      const decision = await evaluateFeedbackPrompt(supabase, {
        athleteId: opts.athleteId, activityId: String(main.garmin_activity_id), runId: main.id, dateStr: dateStr, distanceKm: km ?? 0,
      });
      if (!decision?.push) return;
    }
    const execution = await gradeForPush(main.id, until);
    // Without the question no run was taken, so nothing is lost: the next sync asks.
    if (!asks && Date.now() >= until) return;

    // The day's row, by an id made of the runner and the day: the primary key lets one sync have it. Written before the push, so
    // of two at once one asks.
    const row = {
      id: ledgerId(tag),
      kind: 'post_workout_prompt_ledger',
      title_he: 'ledger', body_he: tag,
      audience_type: 'athlete', audience_id: opts.athleteId,
      schedule_type: 'now', status: 'sent',
      last_sent_at: new Date().toISOString(), sent_count: 1,
      url: `#ledger:${tag}`,
    };
    if (!byMark) {
      const write = () => supabase.from('scheduled_notifications').insert(row);
      let res = await write();
      // Once more: a run the question was chosen for is not chosen again, so with no push now its card is all that is left of it.
      if (res.error && res.error.code !== '23505') res = await write();
      const { error } = res;
      if (error?.code === '23505') return; // another sync is asking, or the first try was written after all: not asked twice
      if (error) throw error; // not known whether it is written: not asked, rather than twice
    }
    // The same row by the same id for a run of `feedback_quality_hour`, which was taken already. Not written: not asked now, and
    // the run waits again for the job, five minutes later. It has a mark until the push is done, so a run that was cut is told of.
    const once = tickLedger(supabase, (step, err) => noteSwallowed(`post-workout.ledger ${step}`, err),
      { kind: row.kind, title_he: row.title_he, audience_type: 'athlete', audience_id: opts.athleteId, idOf: ledgerId });
    if (byMark) {
      const claimed = await once.claim(tag);
      if (claimed === 'failed') await askAgain(supabase, opts.athleteId, main);
      if (claimed !== 'mine') return;
    }

    const send = async (onStart: () => void) => notifyAthlete({
      onStart,
      athleteId: opts.athleteId,
      kind: 'post_workout_prompt',
      copy: (locale) => postWorkoutPromptCopy(locale, {
        activityType: main.activity_type as string | null,
        km,
        execution,
        asks,
        question,
      }),
      // With the question: the feedback link. `activity` stays the Garmin id (the PWA form and workout_feedback
      // key on it); `run` is the athlete_activities uuid the app opens the run by (Q-108).
      // Without it: the run itself, when that link can open it.
      url: (asks ? null : await runInFeedUrl(supabase, main)) ?? postWorkoutPromptUrl(main.garmin_activity_id, main.id),
      tag: `post-workout-${main.garmin_activity_id}`,
      category: 'workouts',
    });
    // Thrown before anything left, the row is given back here too. The run stays taken, as it was: its card is what is left of it.
    if (byMark) { await once.sendClaimed(tag, send, () => 1); return; }
    let started = false;
    try { await send(() => { started = true; }); } catch (err) {
      // It did not go out: without the question the next sync of the day tries again. A run it was asked for (`feedback_pain`) is not
      // chosen again, so nothing more is sent for it: its card in the feed and the week is what is left.
      if (!started) await supabase.from('scheduled_notifications').delete().eq('id', row.id);
      throw err;
    }
  } catch (err) { noteSwallowed('post-workout', err); /* best-effort — never break the sync call that triggered this */ }
}

/**
 * The feed item a runner's own run opens by, or null when its link would open an empty feed or an error: the run was
 * taken out of the feed, has no distance (the app draws no run without one), is not a run, or could not be read.
 * A private run is fine: its author may open it.
 */
export async function feedItemOfRun(
  supabase: ReturnType<typeof createServerClient>,
  run: { id: string; distance?: number | null; activity_type?: string | null },
): Promise<string | null> {
  if (!((run.distance ?? 0) > 0) || !isRunType(run.activity_type)) return null;
  try {
    const { data, error } = await supabase.from('feed_items').select('id').eq('activity_id', run.id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    return data?.id ? String(data.id) : null;
  } catch (err) { noteSwallowed('post-workout.run-link', err); return null; }
}

/**
 * The link to the run for a runner who is asked nothing, or null (feedItemOfRun).
 *
 * By the feed item and not `/feed?activity=`: this push leaves an inbox row of kind `post_workout_prompt`, and the
 * website and the installed apps read `activity=` in such a row as an open question about that Garmin id. With a run's
 * uuid there they would ask it, and save the answer under a wrong id.
 */
async function runInFeedUrl(supabase: ReturnType<typeof createServerClient>, run: Act): Promise<string | null> {
  const item = await feedItemOfRun(supabase, run);
  return item ? `/feed?item=${encodeURIComponent(item)}` : null;
}

/**
 * The post-workout push url for a runner who is asked, and the fallback for one who is not. `activity` = the Garmin id (what /dashboard/feedback and
 * workout_feedback key on — unchanged); `run` = the athlete_activities uuid, which the native
 * app opens the run by. The Garmin id alone was useless to the app, and for some rows negative.
 */
export function postWorkoutPromptUrl(garminActivityId: unknown, activityUuid: unknown): string {
  const g = encodeURIComponent(String(garminActivityId ?? ''));
  const u = typeof activityUuid === 'string' && activityUuid ? `&run=${encodeURIComponent(activityUuid)}` : '';
  return `/dashboard/feedback?activity=${g}${u}`;
}
