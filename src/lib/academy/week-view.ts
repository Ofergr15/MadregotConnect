// ═════════════════════════════════════════════════════════════════════════════
// TRAINEE WEEK VIEW — one trainee's plan week laid out as SEVEN DAYS (Sun..Sat,
// the plan anchor), each day carrying its planned sessions with the four
// engines' answers (from week-vs-plan.ts, unchanged) plus a single `headline`
// picked WATCH-FIRST, and the runs on that day no session claimed.
//
// Watch-first (CLAUDE.md "four engines, not one"): the device's own step list is
// evidence where the other three are inference, so the headline is
//   watch → pace → reps → distance
// — the first engine that answered. Nothing is re-graded here; the headline is
// one of the four answers already on the row, labelled with which engine gave it.
//
// Units: metres and seconds, as stored. The day key is the plan's own date
// (`week_start + n`), never `getDay()` of a clock.
// ═════════════════════════════════════════════════════════════════════════════

import type { ActualActivity } from './adherence';
import type { WorkoutAdherenceRow } from './report';
import { allCounts, otherVsPlanRow, toWeekVsPlanRow, type GradedWeek, type OtherVsPlanRow, type WeekVsPlanRow } from './week-vs-plan';
import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { addDaysToDateStr } from '@/lib/utils';

export type HeadlineEngine = 'watch' | 'pace' | 'reps' | 'distance';

export type Headline =
  | { engine: 'watch' | 'pace'; direction: string; deviationSec: number | null; label: string; truncated: boolean }
  | { engine: 'reps'; needed: number; attempted: number; found: number }
  | { engine: 'distance'; status: string; pct: number | null };

interface SessionFields {
  optional: boolean;
  plannedM: { min: number; max: number };
  ranM: number | null;
  /** Watch-first pick of the four answers; null when no engine answered (not run, ungraded…). */
  headline: Headline | null;
}
export type WeekViewSession = Omit<WeekVsPlanRow, 'sameDay'> & SessionFields;

export interface WeekViewDay {
  date: string;
  /** 0 = Sunday, the plan's own numbering. */
  dayOfWeek: number;
  isToday: boolean;
  sessions: WeekViewSession[];
  /** Runs that day no session claimed (rest-day run, a second run): shown, never scored. */
  otherRuns: { id: string; distanceM: number; durationSec: number; /** It is the run of one of `sameDay`. */ sameDay?: true }[];
  /** The day's other workouts (same-day.ts), each by its own run; `sessions` keeps one a day. */
  sameDay?: (OtherVsPlanRow & SessionFields)[];
  /** Prescribed sessions only (an optional one is not "planned"), with `sameDay` on a day that counts them: `ranM` holds their runs. */
  plannedM: { min: number; max: number };
  ranM: number;
}

export interface TraineeWeekView {
  athleteId: string;
  weekStart: string;
  plannedCount: number;
  completedCount: number;
  /** The counts over every workout, when a day of the week has two. */
  all?: { plannedCount: number; completedCount: number };
  days: WeekViewDay[];
}

export function pickHeadline(r: WeekVsPlanRow): Headline | null {
  if (r.watch.answered) return { engine: 'watch', ...r.watch.value };
  if (r.pace.answered) return { engine: 'pace', ...r.pace.value };
  if (r.reps.answered) return { engine: 'reps', ...r.reps.value };
  if (r.distance.answered) return { engine: 'distance', status: r.distance.value.status, pct: r.distance.value.pct };
  return null;
}

function toSession<T extends OtherVsPlanRow>(w: WorkoutAdherenceRow, row: T): T & SessionFields {
  return {
    ...row,
    optional: !!w.planned?.optional,
    plannedM: { min: w.distance.plannedMin, max: w.distance.plannedMax },
    ranM: w.completed && w.actual ? w.actual.distance : null,
    headline: pickHeadline(row),
  };
}

export function toTraineeWeekView(
  athleteId: string,
  weekStart: string,
  week: GradedWeek & { unmatched?: ActualActivity[] },
  today: string,
): TraineeWeekView {
  const days: WeekViewDay[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDaysToDateStr(weekStart, i);
    const sessions = week.workouts.filter((w) => w.date === date).map((w) => toSession(w, toWeekVsPlanRow(w)));
    const sameDay = (week.sameDay ?? []).filter((w) => w.date === date).map((w) => toSession(w, otherVsPlanRow(w)));
    const otherRuns = (week.unmatched ?? [])
      .filter((a) => a.date === date)
      .map((a) => ({ id: a.id, distanceM: a.distance, durationSec: a.duration, ...(sameDay.some((s) => s.activityId === a.id) ? { sameDay: true as const } : {}) }));
    const prescribed = [...sessions, ...(tellsWorkoutsApart(date) ? sameDay : [])].filter((s) => !s.optional);
    days.push({
      date,
      dayOfWeek: i,
      isToday: date === today,
      sessions,
      otherRuns,
      ...(sameDay.length ? { sameDay } : {}),
      plannedM: {
        min: prescribed.reduce((t, s) => t + (s.plannedM.min || 0), 0),
        max: prescribed.reduce((t, s) => t + (s.plannedM.max || 0), 0),
      },
      ranM: sessions.reduce((t, s) => t + (s.ranM || 0), 0) + otherRuns.reduce((t, r) => t + (r.distanceM || 0), 0),
    });
  }
  return { athleteId, weekStart, plannedCount: week.plannedCount, completedCount: week.completedCount, ...allCounts(week), days };
}
