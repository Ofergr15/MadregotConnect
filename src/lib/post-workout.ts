import { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete } from '@/lib/push';
import { postWorkoutPromptCopy } from '@/lib/notifications/copy';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { resolveExecutionVerdict } from '@/lib/plan-execution/resolve';
import { paceBandTolerancesForActivities } from '@/lib/pace-band/server';
import { getPlanWeekStart } from '@/lib/utils';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';
import { COACH_ID } from '@/lib/constants';
import { pickPlan, planRowsFilter } from '@/lib/plans/scope';
import { ownPlanRowsCount, withoutOwnRows } from '@/lib/plans/scope-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { evaluateFeedbackPrompt } from '@/lib/feedback/prompts-server';
import { noteSwallowed } from '@/lib/errors/swallowed';

// Activities recorded within this many ms of each other are treated as one
// session (e.g. a watch auto-splitting a long run around a pause, or a
// separate short warmup/cooldown recording right before/after the main set) —
// generous enough to bridge a real gap without merging an unrelated later run.
const CLUSTER_GAP_MS = 90 * 60 * 1000;

interface Act { id: string; garmin_activity_id: number; distance: number; activity_type: string | null; start_time: string; duration: number | null }

/**
 * The planned distance/type for one specific date, or null (rest day / no plan
 * loaded). With an athlete, their own academy week wins over the club plan
 * (lib/plans/scope.ts); without one, only the club plan is read.
 * A failed plan read is null too (the feedback push must still go out), unless
 * `throwOnError`: then it throws, for a caller that shows "no plan" to a person.
 */
export async function planTargetForDate(dateStr: string, athleteId?: string | null, opts: { throwOnError?: boolean } = {}): Promise<{ min: number; max: number; type: string; written?: true } | null> {
  const supabase = createServerClient();
  const weekStart = getPlanWeekStart(new Date(`${dateStr}T12:00:00`));
  const [{ data: rowsRaw, error }, ownCounts] = await Promise.all([
    supabase
      .from('weekly_plans')
      .select('parsed_workouts, status, athlete_id')
      .eq('coach_id', COACH_ID)
      .or(planRowsFilter(athleteId))
      .eq('week_start_date', weekStart)
      .order('created_at', { ascending: true }),
    ownPlanRowsCount(athleteId),
  ]);
  if (error && opts.throwOnError) throw error;
  const rows = withoutOwnRows(rowsRaw, ownCounts);
  const plan = pickPlan(rows, athleteId);
  if (!plan?.parsed_workouts) return null;

  const dow = new Date(`${dateStr}T12:00:00`).getDay();
  const day = buildWeekBreakdown(plan.parsed_workouts).dailyDistances.find(d => d.dayOfWeek === dow);
  if (!day || day.max <= 0) return null;
  return { min: day.min, max: day.max, type: day.type, ...(day.written ? { written: true as const } : {}) };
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
 *  outrank the real (but shorter, or split across recordings) planned session. */
async function pickMainActivity(acts: Act[], dateStr: string, athleteId: string): Promise<Act> {
  if (acts.length === 1) return acts[0];

  const target = await planTargetForDate(dateStr, athleteId);
  if (!target) {
    return acts.reduce((a, b) => ((b.distance ?? 0) > (a.distance ?? 0) ? b : a));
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

/**
 * The plan-vs-execution grade to put in the push, or null.
 *
 * Best-effort by design: this runs inside a sync route, and a run that can't be
 * graded (no plan matched, an unparseable workout, a missing table) has to send
 * the plain prompt rather than no prompt. Note the sync calls this BEFORE
 * matchAthleteActivities, so `resolveExecutionVerdict` is doing the matching
 * itself here — and its result is persisted, so the screen the push opens reads
 * the same match rather than recomputing a different one.
 *
 * Watch laps aren't stored by the Garmin sync, so a grade computed here is from
 * distance/duration/pace. The percentage can therefore tighten once the athlete
 * opens the run and the laps get cached — which is the honest behaviour: the
 * per-rep detail genuinely wasn't known yet.
 */
async function gradeForPush(
  activityId: string,
): Promise<{ score: number; direction: string } | null> {
  try {
    const supabase = createServerClient();
    const { tolerances } = await loadAcademySettings();
    // Per run's athlete while `pace_band_setting` is on; the club's tolerances otherwise.
    const verdict = await resolveExecutionVerdict(supabase, activityId, await paceBandTolerancesForActivities(supabase, tolerances, [activityId]));
    if (!verdict || verdict.status !== 'graded' || verdict.score == null) return null;
    if (verdict.direction === 'unknown') return null;
    return { score: verdict.score, direction: verdict.direction };
  } catch {
    return null;
  }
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
 */
export async function notifyMainWorkoutFeedback(opts: { athleteId: string; dateStr: string }): Promise<void> {
  try {
    const supabase = createServerClient();
    // A caller may hand over a whole timestamp ("2026-07-12 06:01:40" or with a T);
    // the ledger and the day query both need the bare day.
    const dateStr = opts.dateStr.slice(0, 10);
    const tag = `postWorkoutPrompt:${opts.athleteId}:${dateStr}`;

    const { count } = await supabase
      .from('scheduled_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('kind', 'post_workout_prompt_ledger')
      .eq('url', `#ledger:${tag}`);
    if ((count || 0) > 0) return; // already prompted for this athlete+day

    const { data: acts } = await supabase
      .from('athlete_activities')
      .select('id, garmin_activity_id, distance, activity_type, start_time, duration')
      .eq('athlete_id', opts.athleteId)
      .gte('start_time', `${dateStr}T00:00:00`)
      .lt('start_time', `${dateStr}T23:59:59.999`);
    if (!acts || acts.length === 0) return;

    const main = await pickMainActivity(acts as Act[], dateStr, opts.athleteId);
    const km = main.distance > 0 ? Math.round((main.distance / 1000) * 10) / 10 : null;

    // Gated rollout (feature_enablements, migration 191): for an athlete with
    // feedback_pain ON, the new rule set decides (lib/feedback/prompt-rules.ts) —
    // quality / long ≥ 18 km push, easy 1-in-4 quiet card, caps, mute, quiet hours,
    // nothing while injured or paused. The card in פיד/השבוע reads the same row.
    // Everyone else keeps the existing one-push-per-day behaviour, unchanged.
    if (await isFeatureEnabled('feedback_pain', opts.athleteId, supabase)) {
      const decision = await evaluateFeedbackPrompt(supabase, {
        athleteId: opts.athleteId, activityId: String(main.garmin_activity_id), dateStr: dateStr, distanceKm: km ?? 0,
      });
      if (!decision?.push) return;
    }
    const execution = await gradeForPush(main.id);

    await notifyAthlete({
      athleteId: opts.athleteId,
      kind: 'post_workout_prompt',
      copy: (locale) => postWorkoutPromptCopy(locale, {
        activityType: main.activity_type as string | null,
        km,
        execution,
      }),
      // `activity` stays the Garmin id (the PWA form and workout_feedback key on it);
      // `run` is the athlete_activities uuid the app opens the run by (Q-108).
      url: postWorkoutPromptUrl(main.garmin_activity_id, main.id),
      tag: `post-workout-${main.garmin_activity_id}`,
      category: 'workouts',
    });

    await supabase.from('scheduled_notifications').insert({
      kind: 'post_workout_prompt_ledger',
      title_he: 'ledger', body_he: tag,
      audience_type: 'athlete', audience_id: opts.athleteId,
      schedule_type: 'now', status: 'sent',
      last_sent_at: new Date().toISOString(), sent_count: 1,
      url: `#ledger:${tag}`,
    });
  } catch (err) { noteSwallowed('post-workout', err); /* best-effort — never break the sync call that triggered this */ }
}

/**
 * The post-workout push url. `activity` = the Garmin id (what /dashboard/feedback and
 * workout_feedback key on — unchanged); `run` = the athlete_activities uuid, which the native
 * app opens the run by. The Garmin id alone was useless to the app, and for some rows negative.
 */
export function postWorkoutPromptUrl(garminActivityId: unknown, activityUuid: unknown): string {
  const g = encodeURIComponent(String(garminActivityId ?? ''));
  const u = typeof activityUuid === 'string' && activityUuid ? `&run=${encodeURIComponent(activityUuid)}` : '';
  return `/dashboard/feedback?activity=${g}${u}`;
}
