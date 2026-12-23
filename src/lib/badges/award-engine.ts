/**
 * Badge award-evaluation engine (roadmap #11, Phase 3 — see
 * supabase/migrations/059_badges.sql). `checkAndAwardBadges` is the ONE place
 * that decides whether an athlete has newly earned a badge: it walks every
 * ACTIVE badge, skips anything already in `athlete_badges` (awards are
 * permanent — once earned, never re-evaluated), evaluates the badge's
 * `rule_type`, and — for anything newly earned — inserts the award row, a
 * `feed_items` achievement post, and a push notification.
 *
 * Call sites (fire-and-forget, best-effort — a badge check must never break
 * the thing that triggered it):
 *  - after Garmin/Strava activity sync (pr_bucket, cumulative_distance,
 *    cumulative_duration, streak_weeks all move on new activities)
 *  - after a race match is created/confirmed (race_count)
 *  - once/day from /api/cron/badges, scoped to `attendance_perfect_month`
 *    only (the one rule that can only be evaluated once a month has ended)
 *
 * Deliberately NOT implemented as a SQL trigger: the PR/streak/cumulative
 * math already lives in TypeScript (lib/prs/pr-buckets.ts, lib/utils.ts) —
 * duplicating it into PL/pgSQL would mean two places that can drift.
 */
import { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete } from '@/lib/push';
import { badgeEarnedCopy } from '@/lib/notifications/copy';
import { getPlanWeekStart, computeWeekStreak, activityWeekStart, activityLocalDateStr } from '@/lib/utils';
import { PR_BUCKETS, PR_RUN_TYPES, filterQualifyingRuns, computeDistanceBests, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { attachLapsForPrs } from '@/lib/prs/attach-laps';
import { readPrExclusions, type PrExclusions } from '@/lib/prs/exclusions-store';
import { fetchAllRows } from '@/lib/supabase/paginate';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isRecentDate, oldRunTest, RACE_NEWS_DAYS, recentSince, type NewsOptions } from '@/lib/activities/recent';
// Keep in sync with the CHECK constraint in 059_badges.sql. Only the types
// this engine knows how to evaluate are listed here — a genuinely new
// rule_type needs a code change (by design, per that migration's comment),
// and until then IMPLEMENTED_RULE_TYPES lets us skip it safely rather than
// throwing on an unrecognised catalog row. `cumulative_duration` is the
// admin "Create New Badge" form's time-based option (see
// api/admin/badges/route.ts) — no v1 seed row uses it, but an admin can
// create one at any time, so the engine must already know how to award it.
export type BadgeRuleType =
  | 'pr_bucket'
  | 'cumulative_distance'
  | 'cumulative_duration'
  | 'streak_weeks'
  | 'race_count'
  | 'attendance_perfect_month';

const IMPLEMENTED_RULE_TYPES = new Set<string>([
  'pr_bucket',
  'cumulative_distance',
  'cumulative_duration',
  'streak_weeks',
  'race_count',
  'attendance_perfect_month',
]);

export interface BadgeRow {
  id: string;
  code: string;
  name_he: string;
  name_en: string;
  icon: string;
  icon_url: string | null;
  rule_type: string;
  rule_params: Record<string, unknown>;
}

export interface AwardedBadgeSummary {
  code: string;
  nameEn: string;
}

type SupabaseServer = ReturnType<typeof createServerClient>;

/** Israel wall-clock calendar date parts (year/month/day), DST-aware. */
function israelDateParts(date: Date = new Date()): { year: number; month: number; day: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}

/**
 * The most recently COMPLETED calendar month (Israel local date), as
 * [firstDayStr, lastDayStr, nextMonthFirstStr] (all YYYY-MM-DD). Exported for
 * unit testing — pure, no I/O.
 */
export function previousCompletedMonthRange(
  now: Date = new Date(),
): { firstDayStr: string; lastDayStr: string; nextMonthFirstStr: string; lastDayNum: number } {
  const { year, month } = israelDateParts(now);
  let prevYear = year;
  let prevMonth = month - 1;
  if (prevMonth === 0) {
    prevMonth = 12;
    prevYear -= 1;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const monthKey = `${prevYear}-${pad(prevMonth)}`;
  const lastDayNum = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate(); // day 0 of next month
  const nextMonth = prevMonth === 12 ? 1 : prevMonth + 1;
  const nextYear = prevMonth === 12 ? prevYear + 1 : prevYear;
  return {
    firstDayStr: `${monthKey}-01`,
    lastDayStr: `${monthKey}-${pad(lastDayNum)}`,
    nextMonthFirstStr: `${nextYear}-${pad(nextMonth)}-01`,
    lastDayNum,
  };
}

interface RuleEvalResult {
  awarded: boolean;
  /**
   * Earned already without the recent runs, so it is the record catching up and not news.
   * Required with `awarded`, so a new rule type has to answer it.
   */
  old: boolean;
  /** Not earned without the runs this import brought (`importedIds`). Said only of streaks. */
  byImport?: boolean;
  context: Record<string, unknown>;
}

const NOT_EARNED: RuleEvalResult = { awarded: false, old: false, context: {} };

// ─── pr_bucket ────────────────────────────────────────────────────────────
// Reuses lib/prs/pr-buckets.ts — the EXACT same tolerance-window math as
// GET /api/athletes/prs — so a badge fires on the same run that route would
// show as the bucket's PR.
function evalPrBucket(runs: RunActivityRow[], oldRuns: RunActivityRow[], ruleParams: Record<string, unknown>, excluded?: PrExclusions): RuleEvalResult {
  const bucketKey = String(ruleParams.bucket || '');
  if (!PR_BUCKETS.some((b) => b.key === bucketKey)) return NOT_EARNED;
  // A run the athlete took out of their records earns no record badge either.
  const best = computeDistanceBests(runs, { excluded }).find((b) => b.key === bucketKey);
  if (!best || best.seconds == null) return NOT_EARNED;
  return {
    awarded: true,
    old: computeDistanceBests(oldRuns, { excluded }).some((b) => b.key === bucketKey && b.seconds != null),
    context: { activityId: best.activityId, date: best.date, seconds: best.seconds },
  };
}

/** One figure over every run, and the same figure over the old runs only. */
interface Total { all: number; old: number }

// ─── cumulative_distance ────────────────────────────────────────────────────
function evalCumulativeDistance({ all: totalKm, old: oldKm }: Total, ruleParams: Record<string, unknown>): RuleEvalResult {
  const thresholdKm = Number(ruleParams.km);
  if (!Number.isFinite(thresholdKm) || totalKm < thresholdKm) return NOT_EARNED;
  return { awarded: true, old: oldKm >= thresholdKm, context: { totalKm: Math.round(totalKm * 10) / 10 } };
}

// ─── cumulative_duration ────────────────────────────────────────────────────
// Admin-creatable time-based milestone (api/admin/badges/route.ts). rule_params
// stores the admin-facing unit (hours), NOT seconds — athlete_activities.duration
// is seconds, so convert the threshold up rather than the total down (avoids
// repeated float division on every check).
function evalCumulativeDuration({ all: totalSeconds, old: oldSeconds }: Total, ruleParams: Record<string, unknown>): RuleEvalResult {
  const thresholdHours = Number(ruleParams.hours);
  if (!Number.isFinite(thresholdHours) || totalSeconds < thresholdHours * 3600) {
    return NOT_EARNED;
  }
  return { awarded: true, old: oldSeconds >= thresholdHours * 3600, context: { totalHours: Math.round((totalSeconds / 3600) * 10) / 10 } };
}

// ─── streak_weeks ───────────────────────────────────────────────────────────
// Same run-type/distance filter as /api/athletes/summary and
// /api/groups/leaderboard (their RUN_TYPES const), feeding the shared
// computeWeekStreak helper — so this streak can never disagree with the
// personal momentum card or the streak leaderboard.
function evalStreakWeeks({ all: streak, old: oldStreak, withoutImport }: Total & { withoutImport: number }, ruleParams: Record<string, unknown>): RuleEvalResult {
  const thresholdWeeks = Number(ruleParams.weeks);
  if (!Number.isFinite(thresholdWeeks) || streak < thresholdWeeks) return NOT_EARNED;
  return { awarded: true, old: oldStreak >= thresholdWeeks, byImport: withoutImport < thresholdWeeks, context: { streakWeeks: streak } };
}

// ─── race_count ─────────────────────────────────────────────────────────────
async function evalRaceCount(
  supabase: SupabaseServer,
  athleteId: string,
  ruleParams: Record<string, unknown>,
  news: NewsOptions,
): Promise<RuleEvalResult> {
  const thresholdCount = Number(ruleParams.count);
  if (!Number.isFinite(thresholdCount)) return NOT_EARNED;
  try {
    const { data, error } = await supabase
      .from('race_matches')
      .select('activity_id')
      .eq('athlete_id', athleteId)
      .eq('is_race', true)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const rows = (data || []) as Array<{ activity_id: string }>;
    if (rows.length < thresholdCount) return NOT_EARNED;
    // Only once the count is reached: the dates of these few races.
    const { data: runs, error: runsError } = await supabase
      .from('athlete_activities')
      .select('id, start_time')
      .in('id', rows.map((r) => r.activity_id));
    if (runsError) throw runsError;
    const oldRaces = ((runs || []) as Array<{ id: string; start_time: string }>).filter(oldRunTest(news, RACE_NEWS_DAYS)).length;
    return {
      awarded: true,
      old: oldRaces >= thresholdCount,
      context: { raceCount: rows.length, activityId: rows[0].activity_id },
    };
  } catch {
    // race_matches (migration 058) may not be applied yet in this env — race
    // count is an optional add-on, so degrade to "not yet earned" (mirrors
    // GET /api/athletes/races's own graceful degrade).
    return NOT_EARNED;
  }
}

// ─── attendance_perfect_month ──────────────────────────────────────────────
// For the most recently COMPLETED calendar month: every team-practice day
// must have an `attending: true` RSVP AND a matching same-day activity (the
// same "confirmed" read-time signal added to GET /api/attendance's
// roster=full branch). Requires at least one team day in the month.
async function evalAttendancePerfectMonth(
  supabase: SupabaseServer,
  athleteId: string,
): Promise<RuleEvalResult> {
  const { firstDayStr, lastDayStr, nextMonthFirstStr, lastDayNum } = previousCompletedMonthRange();
  const monthKey = firstDayStr.slice(0, 7);

  // Team-practice weekdays (0=Sun..6=Sat) — same config source as the
  // reminder crons (app_settings.reminder_config.teamDays; default Tue/Fri).
  const { data: cfgRow } = await supabase.from('app_settings').select('value').eq('key', 'reminder_config').maybeSingle();
  let teamDays: number[] = [2, 5];
  try {
    const cfg = JSON.parse((cfgRow as { value?: string } | null)?.value || '');
    if (Array.isArray(cfg?.teamDays)) teamDays = cfg.teamDays;
  } catch {
    /* default */
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const teamDayDates: string[] = [];
  for (let d = 1; d <= lastDayNum; d++) {
    const dateStr = `${monthKey}-${pad(d)}`;
    const weekday = new Date(`${dateStr}T12:00:00`).getDay();
    if (teamDays.includes(weekday)) teamDayDates.push(dateStr);
  }
  if (teamDayDates.length === 0) return NOT_EARNED; // no team days → nothing to be "perfect" at

  const keys = teamDayDates.map((dateStr) => ({
    dateStr,
    weekStart: getPlanWeekStart(new Date(`${dateStr}T12:00:00`)),
    dayOfWeek: new Date(`${dateStr}T12:00:00`).getDay(),
  }));
  const weekStarts = [...new Set(keys.map((k) => k.weekStart))];

  const [{ data: rsvps, error: rsvpErr }, { data: acts, error: actErr }] = await Promise.all([
    supabase
      .from('workout_attendance')
      .select('week_start_date, day_of_week, attending')
      .eq('athlete_id', athleteId)
      .in('week_start_date', weekStarts),
    supabase
      .from('athlete_activities')
      .select('start_time')
      .eq('athlete_id', athleteId)
      .in('activity_type', PR_RUN_TYPES)
      .gte('start_time', `${firstDayStr}T00:00:00`)
      .lt('start_time', `${nextMonthFirstStr}T00:00:00`),
  ]);
  if (rsvpErr) throw rsvpErr;
  if (actErr) throw actErr;

  const rsvpMap = new Map(
    (rsvps || []).map((r: { week_start_date: string; day_of_week: number; attending: boolean }) => [
      `${r.week_start_date}|${r.day_of_week}`,
      r.attending,
    ]),
  );
  const activityDates = new Set((acts || []).map((a: { start_time: string }) => activityLocalDateStr(a.start_time)));

  const allConfirmed = keys.every((k) => {
    const attending = rsvpMap.get(`${k.weekStart}|${k.dayOfWeek}`);
    return attending === true && activityDates.has(k.dateStr);
  });
  if (!allConfirmed) return NOT_EARNED;

  // The news is the month that ended, not its last run: the daily cron posts it on the 1st.
  // Completed later than that, by runs that only now arrived, it is the record catching up.
  return { awarded: true, old: !isRecentDate(lastDayStr), context: { month: monthKey, teamDaysConfirmed: teamDayDates.length } };
}

/**
 * Evaluate every ACTIVE badge (optionally scoped to a subset of rule_types —
 * used by the daily cron to check only attendance_perfect_month) for one
 * athlete, awarding anything newly earned: an `athlete_badges` row, a
 * `feed_items` achievement post, and a push (category: 'achievements').
 *
 * Never throws on a single rule_type's data being unavailable (e.g. an
 * unapplied migration) — that rule is simply skipped for this call. Safe to
 * call as a fire-and-forget side effect after any activity/race event.
 *
 * NEWS (lib/activities/recent.ts): a badge is posted and pushed only when it needs a run
 * from the last NEWS_DAYS (Israel dates). One the athlete would have earned without those
 * runs is written quietly, whoever asks: the first live sync of a member who connected
 * Garmin today and brought a hundred old runs, the pass after a failed import, a new badge
 * in the catalogue. The runs are read once and judged twice.
 *
 *  - `newRunIds`: runs a routine sync just stored. They count as recent whatever their date
 *    (a watch that synced a week late).
 *  - `quiet`, the Garmin history import: writes only what is not news and leaves the rest. It
 *    reads the same rows as the live sync, and if it got there first it would otherwise write
 *    the badge today's run earned and leave the sync nothing to announce. What it leaves is
 *    not lost: distance, duration, records and races only grow, and the cron asks about the
 *    month every day. A streak can end before another run comes, so one that `importedIds`
 *    (the runs this import stored) completed is written here. A streak that stood without
 *    them was already the live sync's to award.
 */
export async function checkAndAwardBadges(
  athleteId: string,
  opts: { ruleTypes?: BadgeRuleType[]; quiet?: boolean; importedIds?: ReadonlySet<string> } & NewsOptions = {},
): Promise<{ awarded: AwardedBadgeSummary[] }> {
  const supabase = createServerClient();

  let badgeQuery = supabase.from('badges').select('id, code, name_he, name_en, icon, icon_url, rule_type, rule_params').eq('active', true);
  if (opts.ruleTypes?.length) badgeQuery = badgeQuery.in('rule_type', opts.ruleTypes);
  const { data: badgeRows, error: badgesError } = await badgeQuery;
  if (badgesError) {
    // badges/athlete_badges (migration 059) may not be applied yet in this
    // env — degrade to "no badges" rather than breaking the caller.
    return { awarded: [] };
  }
  const badges = (badgeRows || []) as BadgeRow[];
  const candidates = badges.filter((b) => IMPLEMENTED_RULE_TYPES.has(b.rule_type));
  if (candidates.length === 0) return { awarded: [] };

  const { data: existingRows, error: existingError } = await supabase
    .from('athlete_badges')
    .select('badge_id')
    .eq('athlete_id', athleteId);
  if (existingError) return { awarded: [] };
  const alreadyAwarded = new Set((existingRows || []).map((r: { badge_id: string }) => r.badge_id));

  const toEvaluate = candidates.filter((b) => !alreadyAwarded.has(b.id));
  if (toEvaluate.length === 0) return { awarded: [] };

  const all = await evaluateBadges(supabase, athleteId, toEvaluate, opts);
  const earned = opts.quiet ? all.filter((e) => e.old || e.byImport) : all;
  if (earned.length === 0) return { awarded: [] };

  // Decided over the whole pass, not per badge: a pass that earns five badges is
  // a history catch-up however each one looks on its own (#85). Only the ones that are
  // news count: old badges beside today's real one must not silence it.
  const quiet = opts.quiet === true || isCatchUp(earned.filter((e) => !e.old).length, await isNewMember(supabase, athleteId));
  const awarded: AwardedBadgeSummary[] = [];
  for (const { badge, context, old } of earned) {
    const grantedAward = await awardBadge(supabase, athleteId, badge, context, { quiet: quiet || old });
    if (grantedAward) awarded.push({ code: badge.code, nameEn: badge.name_en });
  }

  return { awarded };
}

interface EarnedBadge { badge: BadgeRow; context: Record<string, unknown>; old: boolean; byImport?: boolean }

/** Which of `badges` the athlete's stored data earns, and which of those are not news. */
async function evaluateBadges(
  supabase: SupabaseServer,
  athleteId: string,
  badges: BadgeRow[],
  news: NewsOptions & { importedIds?: ReadonlySet<string> },
): Promise<EarnedBadge[]> {
  const isOld = oldRunTest(news);
  const earned: EarnedBadge[] = [];

  // Lazily computed per-athlete data, shared across every badge of the same
  // rule_type (e.g. vol_100km/500km/1000km all reuse one `totalKm`).
  // Read once for the four record badges, not once each.
  let exclusions: Promise<PrExclusions> | null = null;
  const getExclusions = () => (exclusions ??= readPrExclusions(supabase, athleteId));
  let qualifyingRuns: RunActivityRow[] | null = null;
  const getQualifyingRuns = async (): Promise<RunActivityRow[]> => {
    if (qualifyingRuns) return qualifyingRuns;
    // Paged for the same reason the two PR routes are: a plain select stops at
    // PostgREST's 1000 rows and, ordered newest-first, drops the older years. A
    // `first_10k` badge is by definition awarded on an OLD run, so the truncation
    // hit this harder than it hit the card — and it would have kept the two
    // disagreeing however carefully the bucket math was shared. See
    // lib/supabase/paginate.ts.
    const data = await fetchAllRows<RunActivityRow>((from, to) =>
      supabase
        .from('athlete_activities')
        .select('id, activity_name, activity_type, start_time, distance, duration')
        .eq('athlete_id', athleteId)
        .order('start_time', { ascending: false })
        .order('id')
        .range(from, to),
    );
    // With their laps — the same second query GET /api/athletes/prs and the
    // profile stats route both make. Without it `evalPrBucket` sees no laps at
    // all, so `computeDistanceBests` can only take whole runs scaled to the
    // bucket distance while the PR card the athlete is looking at takes real
    // segments out of longer runs, and the two disagree about the same bucket:
    // measured on one athlete, the `first_hm` badge recorded 1:31:37 (a 20.5 km
    // run scaled up) against a card showing 1:24:14 (an actual 21.097 km
    // stretch). The comment on evalPrBucket claims exact parity with that
    // route; this is what makes it true. Best-effort inside attachLapsForPrs —
    // a failed laps read degrades to the whole-run answer rather than costing
    // the athlete the badge.
    qualifyingRuns = await attachLapsForPrs(
      supabase,
      athleteId,
      filterQualifyingRuns(data),
    );
    return qualifyingRuns;
  };

  // The three lifetime aggregates below are all paged for one reason: a
  // `cumulative_distance` badge at 1000 km is a claim about EVERY kilometre an
  // athlete has ever run, and summing the 1000 rows PostgREST happens to return
  // is not that. On the club's heaviest athlete the truncated sum came to 8,749 km
  // against a real 33,062 — so the milestone badges were being withheld from
  // precisely the people who had passed them by the widest margin.
  let totalKmCache: Total | null = null;
  const getTotalKm = async (): Promise<Total> => {
    if (totalKmCache != null) return totalKmCache;
    const rows = await fetchAllRows<{ id: string; distance: number | null; start_time: string }>((from, to) =>
      supabase.from('athlete_activities').select('id, distance, start_time').eq('athlete_id', athleteId).order('id').range(from, to),
    );
    const km = (list: typeof rows) => list.reduce((sum: number, r) => sum + (r.distance || 0), 0) / 1000;
    totalKmCache = { all: km(rows), old: km(rows.filter(isOld)) };
    return totalKmCache;
  };

  let totalDurationSecCache: Total | null = null;
  const getTotalDurationSeconds = async (): Promise<Total> => {
    if (totalDurationSecCache != null) return totalDurationSecCache;
    const rows = await fetchAllRows<{ id: string; duration: number | null; start_time: string }>((from, to) =>
      supabase.from('athlete_activities').select('id, duration, start_time').or(RUNS_ONLY_OR).eq('athlete_id', athleteId).order('id').range(from, to),
    );
    const seconds = (list: typeof rows) => list.reduce((sum: number, r) => sum + (r.duration || 0), 0);
    totalDurationSecCache = { all: seconds(rows), old: seconds(rows.filter(isOld)) };
    return totalDurationSecCache;
  };

  let streakCache: (Total & { withoutImport: number }) | null = null;
  const getStreak = async (): Promise<Total & { withoutImport: number }> => {
    if (streakCache != null) return streakCache;
    const data = await fetchAllRows<{ id: string; activity_type: string | null; distance: number | null; start_time: string }>(
      (from, to) =>
        supabase
          .from('athlete_activities')
          .select('id, activity_type, distance, start_time')
          .eq('athlete_id', athleteId)
          .order('id')
          .range(from, to),
    );
    const weekKeys = new Set<string>();
    const oldWeekKeys = new Set<string>();
    const ownWeekKeys = new Set<string>();
    for (const a of data) {
      if (!(a.distance && a.distance > 0)) continue;
      if (a.activity_type && !PR_RUN_TYPES.includes(a.activity_type)) continue;
      const week = activityWeekStart(a.start_time);
      weekKeys.add(week);
      if (isOld(a)) oldWeekKeys.add(week);
      if (!news.importedIds?.has(a.id)) ownWeekKeys.add(week);
    }
    // The old streak is counted as it stood at noon of the last day before the recent ones.
    const lastOldDay = new Date(Date.parse(`${recentSince()}T12:00:00Z`) - 86_400_000);
    streakCache = { all: computeWeekStreak(weekKeys), old: computeWeekStreak(oldWeekKeys, lastOldDay), withoutImport: computeWeekStreak(ownWeekKeys) };
    return streakCache;
  };

  for (const badge of badges) {
    let result: RuleEvalResult;
    try {
      switch (badge.rule_type as BadgeRuleType) {
        case 'pr_bucket':
          result = evalPrBucket(await getQualifyingRuns(), (await getQualifyingRuns()).filter(isOld), badge.rule_params, await getExclusions());
          break;
        case 'cumulative_distance':
          result = evalCumulativeDistance(await getTotalKm(), badge.rule_params);
          break;
        case 'cumulative_duration':
          result = evalCumulativeDuration(await getTotalDurationSeconds(), badge.rule_params);
          break;
        case 'streak_weeks':
          result = evalStreakWeeks(await getStreak(), badge.rule_params);
          break;
        case 'race_count':
          result = await evalRaceCount(supabase, athleteId, badge.rule_params, news);
          break;
        case 'attendance_perfect_month':
          result = await evalAttendancePerfectMonth(supabase, athleteId);
          break;
        default:
          result = NOT_EARNED;
      }
    } catch {
      // One rule_type's data being unavailable must not block the others.
      result = NOT_EARNED;
    }

    if (!result.awarded) continue;
    earned.push({ badge, context: result.context, old: result.old, byImport: result.byImport });
  }

  return earned;
}

/**
 * When an award is news and when it is only the record catching up (#85).
 *
 * A member who joins with two years of runs earns first-5K, first-10K, 100 km,
 * 500 km, the streaks and the month's challenge in their first sync. Measured on
 * prod on 2026-09-23: nine achievement posts from one new member in 35 minutes,
 * and 9 to 11 per person on the days new badges were introduced. None of it is
 * something anyone did that day. So those awards are still written (the badge is
 * true and shows on the profile) but post nothing and push nothing.
 *
 *  - a member whose account is younger than NEW_MEMBER_QUIET_DAYS: their first
 *    syncs, and the Garmin history walk after them, are all catch-up;
 *  - a badge that needs no run from the last days: see NEWS on checkAndAwardBadges;
 *  - any single pass that earns more than BURST_LIMIT badges at once: a new
 *    badge rule, or history arriving late, for somebody who is not new.
 *
 * An existing member whose new run earns a badge still gets the post.
 */
export const NEW_MEMBER_QUIET_DAYS = 7;
export const BURST_LIMIT = 2;

export const isCatchUp = (earnedInPass: number, newMember: boolean) =>
  newMember || earnedInPass > BURST_LIMIT;

export function joinedRecently(createdAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!createdAt) return false;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) && now.getTime() - t < NEW_MEMBER_QUIET_DAYS * 86_400_000;
}

/** New in the club, or not let in yet (#77) — either way their awards post nothing. */
export async function isNewMember(supabase: SupabaseServer, athleteId: string): Promise<boolean> {
  const { data } = await supabase.from('athletes').select('created_at, approved').eq('id', athleteId).maybeSingle();
  const row = data as { created_at?: string | null; approved?: boolean | null } | null;
  return row?.approved === false || joinedRecently(row?.created_at);
}

/**
 * Inserts the athlete_badges row + the feed achievement post + the push.
 * With `quiet`, only the row: see isCatchUp.
 * Returns false (no-op) if another concurrent call already awarded this
 * badge (unique_violation on athlete_id+badge_id) — the athlete_badges
 * UNIQUE constraint is the actual source of truth for "already earned".
 *
 * Exported for lib/challenges/engine.ts: a completed challenge is awarded
 * through this exact same helper (challenge_completed rule_type), inheriting
 * the feed post + push rather than duplicating that logic.
 */
export async function awardBadge(
  supabase: SupabaseServer,
  athleteId: string,
  badge: BadgeRow,
  context: Record<string, unknown>,
  opts: { quiet?: boolean } = {},
): Promise<boolean> {
  const { error: insertError } = await supabase.from('athlete_badges').insert({
    athlete_id: athleteId,
    badge_id: badge.id,
    context,
  });
  if (insertError) {
    // 23505 = unique_violation → a concurrent evaluation (e.g. the sync path
    // and the cron overlapping) already awarded it a moment earlier.
    if ((insertError as { code?: string }).code === '23505') return false;
    throw insertError;
  }
  if (opts.quiet) return true;

  // Feed post — EXACT payload contract (a separate task builds the
  // feed-rendering UI against this shape; do not change field names here).
  try {
    await supabase.from('feed_items').insert({
      type: 'achievement',
      author_athlete_id: athleteId,
      occurred_at: new Date().toISOString(),
      payload: {
        badgeCode: badge.code,
        badgeIcon: badge.icon_url || badge.icon,
        badgeNameHe: badge.name_he,
        badgeNameEn: badge.name_en,
      },
    });
  } catch {
    /* best-effort — the award itself already succeeded */
  }

  // Persist + push — category 'achievements'. No actor/icon: badges are a
  // system award, not person-sourced, so the row shows an icon tile (not an
  // avatar) in the Notification Center, and the push falls back to the
  // Madregot app icon per the existing convention in lib/push.ts/sw.ts.
  await notifyAthlete({
    athleteId,
    kind: 'badge',
    // The badge's own name is already bilingual in the DB, so this is the one
    // notification whose nouns don't come from the copy module.
    copy: (locale) => badgeEarnedCopy(locale, { nameHe: badge.name_he, nameEn: badge.name_en }),
    // ?tab=badges, not the bare profile: the copy says "tap to view your
    // achievement" and badges render only under that tab, so without it the push
    // landed on the profile menu and the badge was nowhere on screen. Reported as
    // "the achievement doesn't pop up" (04e04a73) — every one of the ten badge
    // rows sent that day carried the shallow URL.
    url: '/dashboard/profile?tab=badges',
    tag: `badge-${badge.code}-${athleteId}`,
    category: 'achievements',
  });

  return true;
}
