import { GOAL_RACE, goalRaceProgress } from '@/lib/goal-race';
import { pickNextSession, type NextSession } from '@/lib/plans/next-session';
import { planDayKey, type WeekSession } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, getPlanWeekStart } from '@/lib/utils';
import type { MissingReason } from '@/lib/watch/missing';
import {
  buildLast7Report, withWellness, type Last7Report, type ReportActivity, type WellnessNight,
} from '@/lib/reports/last-7-days';
import { isWeekSummaryWindow, weekSummaryAnchor, weekSummaryDismissKey } from '@/lib/reports/week-summary-window';

/**
 * GET /api/feed/top (task 340): the blocks the PWA feed draws above the run cards, decided
 * on the server so the native app asks once instead of seven times. Every rule here is
 * the one the PWA component applies on the client, moved, not re-invented — each builder
 * names the component it mirrors. The data comes from the same route handlers those
 * components call (see the route), so the privacy filtering is theirs too.
 */

// ── Goal race (GoalRaceBanner) ───────────────────────────────────────────────

export interface GoalRaceBlock {
  /** Key into the `dashboard` messages ("valenciaMarathon"). */
  nameKey: string;
  /** Race day, YYYY-MM-DD. */
  date: string;
  days: number;
  /** 1-based week of the block; 0 = the block has not started. */
  week: number;
  totalWeeks: number;
}

/** null once the day after race day has begun — the banner's own `raceOver`. */
export function goalRaceBlock(nowMs: number): GoalRaceBlock | null {
  if (GOAL_RACE.date.getTime() + 86_400_000 < nowMs) return null;
  const p = goalRaceProgress(nowMs);
  return {
    nameKey: GOAL_RACE.nameKey,
    date: `${GOAL_RACE.date.getFullYear()}-${String(GOAL_RACE.date.getMonth() + 1).padStart(2, '0')}-${String(GOAL_RACE.date.getDate()).padStart(2, '0')}`,
    days: p.days, week: p.week, totalWeeks: p.totalWeeks,
  };
}

// ── Next session (NextSessionCard) ───────────────────────────────────────────

export interface WeeklyBody { currentWeekStart: string; hasPlan: boolean; hasClubPlan?: boolean; sessions: WeekSession[] }
export interface RunRow { id?: string; start_time: string; distance: number | null; duration?: number | null; moving_duration?: number | null }

export interface DoneToday { session: WeekSession; km: number; sec: number; pace: number; runId: string | null }
export interface NextSessionBlock {
  /** The plan week the sessions come from (Sunday). */
  weekStart: string;
  hasClubPlan: boolean;
  next: (NextSession<WeekSession> & {
    /** Does the card ask "coming?" (club team day, or a one-day quality session). */
    asksRsvp: boolean;
    /** `weekStart` for GET /api/attendance/lineup when `asksRsvp`. */
    lineupWeekStart: string;
  }) | null;
  /** Today's session already run: what was run, drawn with a ✓ above `next`. */
  doneToday: DoneToday | null;
}

/** The card's `next` + `doneToday` memos. null when the card renders nothing. */
export function nextSessionBlock(
  weekly: WeeklyBody | null,
  todayRuns: RunRow[] | null,
  teamDays: number[] | null,
  todayKey: string,
  hour: number,
): NextSessionBlock | null {
  if (!weekly?.hasPlan || !todayRuns) return null;
  const runsKmByDate: Record<string, number[]> = {};
  for (const a of todayRuns) (runsKmByDate[a.start_time.slice(0, 10)] ||= []).push((a.distance || 0) / 1000);

  const byDate = new Map<string, WeekSession[]>();
  for (const s of weekly.sessions) {
    const key = planDayKey(weekly.currentWeekStart, s.dayOfWeek);
    byDate.set(key, [...(byDate.get(key) || []), s]);
  }
  const next = pickNextSession({
    sessionsFor: (key) => (byDate.get(key) || []).filter((s) => s.kmMax > 0),
    todayKey, tomorrowKey: addDaysToDateStr(todayKey, 1), hour, runsKmByDate,
  });

  let doneToday: DoneToday | null = null;
  if (!next || next.date !== todayKey) {
    const todays = weekly.sessions.filter((x) => planDayKey(weekly.currentWeekStart, x.dayOfWeek) === todayKey && x.kmMax > 0);
    const runs = todayRuns.filter((a) => a.start_time.slice(0, 10) === todayKey && (a.distance || 0) > 0);
    if (todays.length && runs.length) {
      const meters = runs.reduce((n, a) => n + (a.distance || 0), 0);
      // With no next session the card cannot tell done from skipped-after-22:00, so most of it must be run.
      if (next || meters / 1000 >= (todays[0].kmMin || todays[0].kmMax) * 0.75) {
        const sec = runs.reduce((n, a) => n + (a.moving_duration || a.duration || 0), 0);
        doneToday = { session: todays[0], km: meters / 1000, sec, pace: sec && meters ? sec / (meters / 1000) : 0, runId: runs[0].id ?? null };
      }
    }
  }
  if (!next && !doneToday) return null;
  const asksRsvp = (x: WeekSession) => (x.daySession ? !!x.daySession.quality : !!teamDays?.includes(x.dayOfWeek));
  return {
    weekStart: weekly.currentWeekStart,
    hasClubPlan: !!weekly.hasClubPlan,
    next: next
      ? { ...next, asksRsvp: asksRsvp(next.session), lineupWeekStart: getPlanWeekStart(new Date(`${next.date}T12:00:00`)) }
      : null,
    doneToday,
  };
}

// ── Week watch (WeekWatchCard) ───────────────────────────────────────────────

export interface WatchBody {
  garminConnected: boolean;
  weekStartDate: string;
  onWatch: string[];
  days?: Record<string, { sentAt: string; ran?: boolean }>;
  provider?: string;
  missing?: { expected: string[]; missing: string[]; reason: MissingReason | null; fixable: boolean } | null;
}
export interface WeekWatchBlock {
  /** 'missing' = the red card; 'allSent' = the small green one after a send that all arrived. */
  status: 'missing' | 'allSent';
  weekStartDate: string;
  expected: string[];
  missing: string[];
  onWatch: string[];
  reason: MissingReason | null;
  fixable: boolean;
  /** For 'allSent': the newest send. ✕ hides the card until a newer one (PWA key `week-watch-ok-hidden`). */
  latestSentAt: string | null;
}

/** null wherever the card renders nothing (Apple watch, nothing sent, a stale green). */
export function weekWatchBlock(watch: WatchBody | null, nowMs: number): WeekWatchBlock | null {
  if (!watch || watch.provider === 'apple' || !watch.missing) return null;
  const m = watch.missing;
  if (!m.expected.length) return null;
  const base = {
    weekStartDate: watch.weekStartDate, expected: m.expected, missing: m.missing, onWatch: watch.onWatch,
    reason: m.reason, fixable: m.fixable,
  };
  if (m.missing.length) return { status: 'missing', ...base, latestSentAt: null };
  const latest = Object.values(watch.days || {}).map((d) => d.sentAt).filter(Boolean).sort().at(-1) || '';
  if (!latest || nowMs - Date.parse(latest) >= 36 * 3600 * 1000) return null;
  return { status: 'allSent', ...base, latestSentAt: latest };
}

// ── Last week (WeekSummaryCard) ──────────────────────────────────────────────

export interface LastWeekBlock {
  /** The Saturday the report ends on. */
  anchor: string;
  /** The PWA's localStorage key for ✕ — one per Saturday. */
  dismissKey: string;
  report: Last7Report;
  /** The week before, for the story editor's comparison (evening release). */
  previous: Last7Report | null;
  access: { tester: boolean; preview: boolean };
}

/** Is the card's window open right now, and which Saturday it is about. */
export function lastWeekWindow(todayKey: string, weekday: number, hour: number): string | null {
  return isWeekSummaryWindow({ weekday, hour }) ? weekSummaryAnchor(todayKey, weekday) : null;
}

/** The report the card draws; null on a week with no runs (nothing to lead the feed with). */
export function lastWeekBlock(
  anchor: string,
  acts: ReportActivity[],
  nights: WellnessNight[],
  withPrevious: boolean,
  access: { tester: boolean; preview: boolean },
): LastWeekBlock | null {
  const report = withWellness(buildLast7Report(acts, anchor), nights);
  if (report.runs === 0) return null;
  return {
    anchor, dismissKey: weekSummaryDismissKey(anchor), report,
    previous: withPrevious ? withWellness(buildLast7Report(acts, addDaysToDateStr(anchor, -7)), nights) : null,
    access,
  };
}
