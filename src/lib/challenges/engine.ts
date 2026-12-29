/**
 * Challenge award-evaluation engine (roadmap #13, Phase 4 — see
 * supabase/migrations/062_challenges.sql). Mirrors lib/badges/award-engine.ts:
 * `checkAndAwardChallenges` is the one place that decides whether an athlete
 * (or, for a 'group' challenge, their whole pace group) has hit a challenge's
 * target within its date window, and awards the underlying badge via the
 * SAME `awardBadge` helper badges uses — a completed challenge inherits the
 * feed post + push for free, no duplicated logic.
 *
 * Call sites (fire-and-forget, best-effort, same places as
 * checkAndAwardBadges): after Garmin/Strava activity sync. Challenges are
 * inherently time-boxed, so — unlike badges — this does NOT need a daily cron
 * sweep: nothing changes for a challenge between one athlete's activity syncs.
 */
import { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { awardBadge, isNewMember, type BadgeRow } from '@/lib/badges/award-engine';
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';

export type ChallengeMetric = 'distance_km' | 'workout_count' | 'elevation_m';
export type ChallengeScope = 'individual' | 'group';

export interface ChallengeRow {
  id: string;
  badge_id: string;
  name_he: string;
  name_en: string;
  metric: ChallengeMetric;
  target_value: number;
  scope: ChallengeScope;
  start_date: string;
  end_date: string;
}

interface ActivityForMetric extends RunActivityRow {
  elevation_gain?: number | null;
}

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * Sums the given metric across activities within [startDate, endDate]
 * (inclusive, by the activity's local start_time date). Pure — no I/O — so
 * it's unit-testable without a DB. Restricted to qualifying runs throughout
 * (same run-type filter as PRs/badges) so a challenge can't be padded with a
 * walk or an untagged GPS glitch.
 */
export function computeMetricValue(
  metric: ChallengeMetric,
  activities: ActivityForMetric[],
  startDate: string,
  endDate: string,
): number {
  const inWindow = activities.filter((a) => {
    const d = a.start_time.slice(0, 10);
    return d >= startDate && d <= endDate;
  });
  const qualifying = filterQualifyingRuns(inWindow);
  switch (metric) {
    case 'distance_km':
      return qualifying.reduce((sum, a) => sum + (a.distance || 0), 0) / 1000;
    case 'workout_count':
      return qualifying.length;
    case 'elevation_m':
      return qualifying.reduce((sum, a) => sum + (a.elevation_gain || 0), 0);
    default:
      return 0;
  }
}

/**
 * The set of athletes whose activities count toward `athleteId`'s progress
 * on this challenge: just themself for 'individual', or their whole pace
 * group (pooled) for 'group'. Empty for a 'group' challenge when the athlete
 * has no group — a group challenge simply can't apply to them.
 */
async function resolveParticipantIds(
  supabase: SupabaseServer,
  athleteId: string,
  scope: ChallengeScope,
): Promise<string[]> {
  if (scope === 'individual') return [athleteId];
  const { data: self } = await supabase.from('athletes').select('group_id').eq('id', athleteId).maybeSingle();
  const groupId = (self as { group_id?: string | null } | null)?.group_id;
  if (!groupId) return [];
  // Runners not approved yet don't count toward the group's total (#77).
  const { data: members } = await supabase
    .from('athletes')
    .select('id')
    .eq('group_id', groupId)
    .or('approved.is.null,approved.eq.true');
  return (members || []).map((m: { id: string }) => m.id);
}

/** Days after its end that a challenge can still be finished by a run that synced late. */
const LATE_SYNC_DAYS = 2;

/** `date` (YYYY-MM-DD) shifted by whole days, as YYYY-MM-DD. */
function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The participants' activities inside the challenge window.
 *
 * The window is pushed to the server, and that is a correctness fix rather than a
 * tuning one. PostgREST caps a response at 1000 rows and says nothing when it
 * truncates. This read had no date filter and no `.order()` at all, while its only
 * caller immediately narrowed the result to `[start_date, end_date]` — so a
 * few-week challenge was being computed from an arbitrary thousand rows drawn out
 * of a decade of running. Measured 2026-09-13: `athlete_activities` holds 30,278
 * rows across 23 athletes, and 14 athletes are individually past 1000. For a
 * `group`-scope challenge the participant set is a whole pace group, so the
 * shortfall was worst exactly where the feature matters.
 *
 * What that looked like: progress reading far too LOW, frequently 0, a challenge
 * the group had genuinely completed never awarding its badge, and — because an
 * unordered OFFSET-less read is not stable — the bar moving on refresh.
 *
 * Padded a day either side on purpose. `computeMetricValue` remains the authority
 * on the window; it compares `start_time.slice(0, 10)` as text, whereas this is a
 * timestamptz comparison, and `start_time` holds the watch's LOCAL wall clock
 * (Convention A) rather than a true instant. The pad makes this filter a strict
 * superset of what the caller keeps, so no arithmetic disagreement between the two
 * layers can ever drop a run the athlete actually did.
 */
async function fetchActivities(
  supabase: SupabaseServer,
  athleteIds: string[],
  startDate: string,
  endDate: string,
): Promise<ActivityForMetric[]> {
  if (athleteIds.length === 0) return [];
  // Paged: a club-wide month-long challenge is ~100 members × ~30 runs, past the
  // 1000-row PostgREST cap — an unpaged read silently dropped the overflow from the total.
  return fetchAllRows<ActivityForMetric>((from, to) => supabase
    .from('athlete_activities')
    .select('id, activity_type, start_time, distance, duration, elevation_gain')
    .in('athlete_id', athleteIds)
    .gte('start_time', shiftDate(startDate, -1))
    .lt('start_time', shiftDate(endDate, 2))
    .order('id')
    .range(from, to) as unknown as PromiseLike<{ data: ActivityForMetric[] | null; error: unknown }>);
}

/**
 * Live progress for one athlete against one currently-active challenge — the
 * read side for GET /api/challenges. For a 'group' challenge, this is the
 * athlete's WHOLE pace group's pooled progress (matches how it's actually
 * won), not just their own.
 */
export async function computeChallengeProgress(
  supabase: SupabaseServer,
  athleteId: string,
  challenge: ChallengeRow,
): Promise<number> {
  const participantIds = await resolveParticipantIds(supabase, athleteId, challenge.scope);
  if (participantIds.length === 0) return 0;
  const activities = await fetchActivities(supabase, participantIds, challenge.start_date, challenge.end_date);
  return computeMetricValue(challenge.metric, activities, challenge.start_date, challenge.end_date);
}

/**
 * Evaluates every currently-active challenge (and one that has just ended) for one athlete, awarding
 * anything newly completed. For a 'group' challenge that crosses its target,
 * EVERY member of that athlete's group is awarded (not just the one whose
 * sync triggered this check) — `awardBadge`'s unique_violation handling
 * makes re-awarding an already-completed member a safe no-op.
 */
export async function checkAndAwardChallenges(athleteId: string, opts: { privateCard?: boolean; quiet?: boolean } = {}): Promise<{ awarded: string[] }> {
  const supabase = createServerClient();
  // Israel's calendar day: the UTC date is still yesterday until 02:00/03:00 Israel, so a
  // challenge ending yesterday kept awarding and one starting today was skipped (same bug
  // #204 fixed in GET /api/challenges).
  const today = israelToday();

  // One that ended up to LATE_SYNC_DAYS ago is asked too: the run of its last evening arrives after midnight, and nothing
  // else ever looks at it again. Only runs inside the window count, so a late look finishes nothing that was not finished.
  const { data: rows, error } = await supabase
    .from('challenges')
    .select('id, badge_id, name_he, name_en, metric, target_value, scope, start_date, end_date')
    .eq('active', true)
    .lte('start_date', today)
    .gte('end_date', shiftDate(today, -LATE_SYNC_DAYS));
  if (error) return { awarded: [] }; // migration 062 may not be applied yet — degrade gracefully

  const challenges = (rows || []) as ChallengeRow[];
  if (challenges.length === 0) return { awarded: [] };

  // Separate queries + a manual JS join, not an embedded-relation select
  // string — the untyped Supabase client can't infer a proper row type
  // across relations (same reason GET /api/athletes/badges joins in JS).
  const { data: badgeRows } = await supabase
    .from('badges')
    .select('id, code, name_he, name_en, icon, icon_url, rule_type, rule_params')
    .in('id', challenges.map((c) => c.badge_id));
  const badgeById = new Map(((badgeRows || []) as BadgeRow[]).map((b) => [b.id, b]));

  const { data: ownAwards } = await supabase.from('athlete_badges').select('badge_id').eq('athlete_id', athleteId);
  const alreadyAwarded = new Set((ownAwards || []).map((r: { badge_id: string }) => r.badge_id));

  const awarded: string[] = [];

  for (const challenge of challenges) {
    if (alreadyAwarded.has(challenge.badge_id)) continue;
    const badge = badgeById.get(challenge.badge_id);
    if (!badge) continue;

    try {
      const participantIds = await resolveParticipantIds(supabase, athleteId, challenge.scope);
      if (participantIds.length === 0) continue;
      const activities = await fetchActivities(supabase, participantIds, challenge.start_date, challenge.end_date);
      const value = computeMetricValue(challenge.metric, activities, challenge.start_date, challenge.end_date);
      if (value < challenge.target_value) continue;

      const context = { challengeId: challenge.id, finalValue: Math.round(value * 10) / 10 };
      // Individual → just this athlete. Group → every pooled member, since
      // the whole group just won together (existing holders are a harmless
      // no-op via athlete_badges' unique constraint inside awardBadge).
      const toAward = challenge.scope === 'individual' ? [athleteId] : participantIds;
      for (const memberId of toAward) {
        // A member who just joined finished it with runs from before they were
        // here: recorded, not posted (#85, see isCatchUp).
        const quiet = opts.quiet || await isNewMember(supabase, memberId);
        const grantedAward = await awardBadge(supabase, memberId, badge, context, { quiet, privateCard: opts.privateCard && memberId === athleteId });
        if (grantedAward && memberId === athleteId) awarded.push(badge.code);
      }
    } catch {
      // One challenge's data being unavailable must not block the others.
      continue;
    }
  }

  return { awarded };
}
