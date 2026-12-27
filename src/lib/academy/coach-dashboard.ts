// ═════════════════════════════════════════════════════════════════════════════
// ACADEMY COACH DASHBOARD — per trainee: compliance THIS plan week and each of
// the 4 before it, and a flag for every quality session (intervals / tempo /
// fartlek / progressive, `isQualityWorkout`) that was prescribed and not run.
//
// Pure: the route hands in five `computeAcademyWeekAdherence({ withQuality })`
// reports (this week first) and the Israel date. The counts are the compliance
// table's own (`plannedCount` / `completedCount` from assessWeek), never
// re-derived, so the two screens cannot disagree about a week.
//
// "Missed" only for a day that is OVER: today's session is not missed at 07:00,
// and a future one never is. Optional sessions are never missed (adherence.ts).
// ═════════════════════════════════════════════════════════════════════════════

import type { AthleteAdherence, WorkoutAdherenceRow } from './report';

export const HISTORY_WEEKS = 4;

export interface DashboardWeek {
  weekStart: string;
  plannedCount: number;
  completedCount: number;
  /** completed / planned, null for a week with nothing planned (not a 0%). */
  completionRate: number | null;
  qualityPlanned: number;
  qualityMissed: number;
}

export interface MissedQualityFlag {
  kind: 'missed_quality';
  date: string;
  weekStart: string;
  name: string;
}

export interface DashboardTrainee {
  athleteId: string;
  name: string;
  thisWeek: DashboardWeek;
  /** The 4 plan weeks before this one, most recent first. */
  lastWeeks: DashboardWeek[];
  /** Mean completion over the 4 past weeks that had a plan; null when none did. */
  lastWeeksRate: number | null;
  flags: MissedQualityFlag[];
}

export interface CoachDashboard {
  today: string;
  weekStart: string;
  trainees: DashboardTrainee[];
}

type Week = { weekStart: string; athletes: AthleteAdherence[] };

const isPrescribed = (w: WorkoutAdherenceRow) => !w.planned?.optional;
const isMissed = (w: WorkoutAdherenceRow, today: string) => isPrescribed(w) && !w.completed && w.date < today;

function summarise(weekStart: string, a: AthleteAdherence | undefined, today: string): { week: DashboardWeek; flags: MissedQualityFlag[] } {
  if (!a) {
    return { week: { weekStart, plannedCount: 0, completedCount: 0, completionRate: null, qualityPlanned: 0, qualityMissed: 0 }, flags: [] };
  }
  // With the days' other workouts (same-day.ts), but for one nobody can judge. All here is counts and missed flags, so
  // the route does not ask for the ones that are only shown.
  const { plannedCount, completedCount } = a.week.all ?? a.week;
  const quality = [...a.week.workouts, ...(a.week.sameDay ?? []).filter((w) => !w.notJudged)].filter((w) => w.quality && isPrescribed(w));
  const missed = quality.filter((w) => isMissed(w, today));
  return {
    week: {
      weekStart,
      plannedCount,
      completedCount,
      completionRate: plannedCount > 0 ? completedCount / plannedCount : null,
      qualityPlanned: quality.length,
      qualityMissed: missed.length,
    },
    flags: missed.map((w) => ({ kind: 'missed_quality' as const, date: w.date, weekStart, name: w.name })),
  };
}

/**
 * `weeks[0]` is this plan week, `weeks[1..4]` the four before it. `ids` fixes WHO
 * is on the board — the caller's own trainees — so a report row for anyone else is
 * ignored even if one slipped in.
 */
export function buildCoachDashboard(input: {
  today: string;
  weeks: Week[];
  ids: string[];
}): CoachDashboard {
  const [current, ...past] = input.weeks;
  const allowed = new Set(input.ids);
  const names = new Map<string, string>();
  for (const w of input.weeks) for (const a of w.athletes) if (allowed.has(a.athleteId) && !names.has(a.athleteId)) names.set(a.athleteId, a.name);

  const trainees: DashboardTrainee[] = [...names.keys()].map((id) => {
    const now = summarise(current.weekStart, current.athletes.find((a) => a.athleteId === id), input.today);
    const before = past.slice(0, HISTORY_WEEKS).map((w) => summarise(w.weekStart, w.athletes.find((a) => a.athleteId === id), input.today));
    const rated = before.map((b) => b.week.completionRate).filter((r): r is number => r != null);
    return {
      athleteId: id,
      name: names.get(id) ?? '',
      thisWeek: now.week,
      lastWeeks: before.map((b) => b.week),
      lastWeeksRate: rated.length ? rated.reduce((s, r) => s + r, 0) / rated.length : null,
      flags: [...now.flags, ...before.flatMap((b) => b.flags)].sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0)),
    };
  });

  // Who to look at first: missed quality this week, then over the five weeks, then the
  // lowest past completion; name last so the order is stable.
  trainees.sort((a, b) =>
    b.thisWeek.qualityMissed - a.thisWeek.qualityMissed
    || b.flags.length - a.flags.length
    || (a.lastWeeksRate ?? 2) - (b.lastWeeksRate ?? 2)
    || a.name.localeCompare(b.name, 'he'));

  return { today: input.today, weekStart: current.weekStart, trainees };
}
