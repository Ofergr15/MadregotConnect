/**
 * The academy coach's Management page — "today, by trainee" (mockup ~/.cache/madregot/attendance-nav/
 * academy-coach.html, approved 2026-10-17): every trainee at a glance, so a coach
 * never has to open one to learn that something is wrong.
 *
 * Pure: the route (GET /api/academy/coach-today) loads the week reports and the
 * feedback rows and hands them here. Everything is per TRAINEE, sorted so the ones
 * that need the coach come first.
 */

import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import type { ActualActivity } from './adherence';
import type { AthleteAdherence, WorkoutAdherenceRow } from './report';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { plannedEndsMetres } from './planned-ends';
import { plannedRangeFields, type PlannedRangeFields } from './board';
import { newPainReason, rpeHighReason, type MonitoringReason, type PainReportRow, type TraineeReportRow } from './monitoring';

export type DayState = 'done' | 'missed' | 'rest' | 'upcoming' | 'today';

/** `plannedMinM`… (PlannedRangeFields): only on a session the coach wrote as a range. */
export interface BoardToday extends PlannedRangeFields {
  name: string;
  /** Planned distance, metres (mid-point of the plan's range). */
  plannedM: number;
  paceMin: number | null;
  paceMax: number | null;
  state: 'done' | 'notyet' | 'missed' | 'rest';
  actual: { distanceM: number; durationSec: number; pace: number | null; hr: number | null } | null;
  /** Plan-vs-execution accuracy 0..100, when graded. */
  score: number | null;
  direction: string | null;
  /** Switch `coach_runs_without_plan`: today's runs that no planned workout took. Absent = none, or off. */
  unplanned?: UnplannedRun[];
  /** The day's other workouts, each done by its own run (report.ts `sameDay`). */
  sameDay?: Array<{ name: string; plannedM: number; state: 'done' | 'notyet'; workoutKey?: string; actual: { distanceM: number } | null; score: number | null; optional?: true }>;
}

/** A run no planned workout took. Never its name: a watch may write a place in it. */
export interface UnplannedRun { activityId: string; distanceM: number; durationSec: number; pace: number | null; hr: number | null }

/** One of the last seven days' runs with no planned workout, for the list of what was done. */
export interface RunWithoutPlan extends UnplannedRun { athleteId: string; name: string; date: string }

/** So many in the list, as the events beside it are 15: a week of a whole academy is not a list anybody reads. */
export const RUNS_WITHOUT_PLAN_MAX = 50;

export type Reason =
  | { kind: 'missedStreak'; count: number }
  /** `level` is a PAIN level; workout_feedback stores none, so it is null (it used to carry the run's RPE). */
  | { kind: 'pain'; detail: string | null; level: number | null }
  | { kind: 'wantsReply'; comment: string | null }
  | { kind: 'offPlan'; direction: string; score: number | null }
  /** Flag academy_monitoring_v1 only (lib/academy/monitoring.ts): `rpeHigh`, `newPain`. */
  | MonitoringReason;

export interface BoardTrainee {
  athleteId: string;
  name: string;
  /** Neither Garmin nor Strava, and no run logged lately: their past days without a run are not known, so they are neutral in `strip`. */
  notConnected?: true;
  today: BoardToday;
  tomorrow: ({ name: string; plannedM: number } & PlannedRangeFields) | null;
  /** The last seven days, oldest first, today last. */
  strip: Array<{ date: string; state: DayState }>;
  /**
   * `plannedMin` / `plannedMax`: the ends of `planned`, apart only when a session was written as a range.
   * `all`: with the days' second workouts, when there are any.
   */
  weekKm: { done: number; planned: number; plannedMin?: number; plannedMax?: number; all?: { done: number; planned: number } };
  lastFeel: { feel: number | null; difficulty: number | null } | null;
  reasons: Reason[];
  /** No week written for them this week, and the club's is not theirs (report.ts `noPlan`): not a rest day. */
  noPlan?: true;
  /** This week's plan could not be read: `today.name` says so, and nothing planned is known. Neither a rest day nor `noPlan`. */
  planNotRead?: true;
}

export interface BoardEvent {
  athleteId: string;
  name: string;
  at: string; // ISO or YYYY-MM-DD
  kind: 'run' | 'pain' | 'reply' | 'feedback';
  text: string | null;
  score?: number | null;
}

export interface FeedbackRow {
  athlete_id: string;
  created_at: string;
  feel: number | null;
  difficulty: number | null;
  pain: boolean | null;
  pain_detail: string | null;
  wants_feedback: boolean | null;
  comment: string | null;
  coach_reply: string | null;
}

/** Said in place of the day's workout: every installed app prints the name as it comes, and has no state for "not known". */
export const PLAN_NOT_READ = 'לא הצלחנו לקרוא את התוכנית';

const mid = (w: { planned: { distanceMin: number; distanceMax: number } }) =>
  Math.round((w.planned.distanceMin + w.planned.distanceMax) / 2);

const unplannedRun = (r: ActualActivity): UnplannedRun => ({
  activityId: r.id,
  distanceM: r.distance || 0,
  durationSec: r.movingDuration || r.duration || 0,
  pace: r.averagePace ?? null,
  hr: r.averageHr ?? null,
});

const isPlanned = (w: WorkoutAdherenceRow) => !w.planned.optional;

/** A score this low on a run that drifted is worth a coach's eye. */
const OFF_PLAN_SCORE = 70;
const OFF_PLAN_DIRECTIONS = new Set(['too_fast', 'too_slow', 'mixed']);
const PAIN_RECENT_DAYS = 3;

/** What GET /api/academy/coach-today could not read (`missing`): the board leaves it out, which is not "nothing there". */
export type CoachTodayPart = 'missed' | 'thisWeek' | 'lastWeek' | 'nextWeek' | 'feedback' | 'contact' | 'effort' | 'pain';

export function buildCoachBoard(input: {
  today: string;
  /** Who has nothing connected and logs nothing (no-data-server.ts). */
  noData?: ReadonlySet<string>;
  /** This week's and last week's reports (and next week's, for "tomorrow" on a Saturday). */
  reports: AthleteAdherence[][];
  feedback: FeedbackRow[];
  /** The day a trainee came back from injured / paused (`backOn`, lib/coach/attention): what they missed before it is no streak. */
  back?: ReadonlyMap<string, string>;
  /**
   * Switch `academy_missed_streak`: how many planned runs each missed in a row, by the one rule (missed-streak.ts), in
   * place of the count below. Absent = the switch is off, and the count is as it was. Empty = nobody, or it was not read.
   */
  missed?: ReadonlyMap<string, number>;
  /**
   * Flag academy_monitoring_v1: the trainees' self-reports and pain reports of the window. Absent =
   * flag off, and neither `rpeHigh` nor `newPain` is ever raised.
   */
  monitoring?: { reports: Array<TraineeReportRow & { athlete_id: string }>; painReports: Array<PainReportRow & { athlete_id: string }> };
  /** Switch `coach_runs_without_plan`: with `today.unplanned` and `runsWithoutPlan`. Absent = off, and neither is there. */
  withoutPlan?: boolean;
}): { trainees: BoardTrainee[]; events: BoardEvent[]; runsWithoutPlan?: RunWithoutPlan[] } {
  const { today } = input;
  const tomorrow = addDaysToDateStr(today, 1);
  const days = Array.from({ length: 7 }, (_, i) => addDaysToDateStr(today, i - 6));

  // Every planned workout of every trainee, by athlete, across the weeks given.
  const byAthlete = new Map<string, { name: string; rows: WorkoutAdherenceRow[]; more: WorkoutAdherenceRow[]; loose: ActualActivity[] }>();
  input.reports.forEach((report) => {
    for (const a of report) {
      const entry = byAthlete.get(a.athleteId) ?? { name: a.name, rows: [], more: [], loose: [] };
      entry.rows.push(...a.week.workouts);
      entry.more.push(...(a.week.sameDay ?? []));
      entry.loose.push(...(a.week.unmatched ?? []));
      byAthlete.set(a.athleteId, entry);
    }
  });

  const fbByAthlete = new Map<string, FeedbackRow[]>();
  for (const f of [...input.feedback].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const list = fbByAthlete.get(f.athlete_id) ?? [];
    list.push(f);
    fbByAthlete.set(f.athlete_id, list);
  }

  const trainees: BoardTrainee[] = [];
  const events: BoardEvent[] = [];
  const runsWithoutPlan: RunWithoutPlan[] = [];

  const thisWeek = new Map((input.reports[0] ?? []).map((a) => [a.athleteId, a]));

  // Weeks nobody can tell about, by the week's first day and whose.
  const unread = new Set(input.reports.flatMap((r, i) => r.filter((a) => a.notRead).map((a) => `${a.athleteId}|${i}`)));
  const thisWeekStart = planWeekStartOf(today);
  /** This week's report is the first one, and last week's the second when it was read. */
  const known = (athleteId: string, d: string) => !unread.has(`${athleteId}|${d >= thisWeekStart ? 0 : 1}`);

  for (const [athleteId, { name, rows, more, loose }] of byAthlete) {
    const planned = rows.filter(isPlanned);
    const onDay = (d: string) => planned.filter((w) => w.date === d);

    const noData = !!input.noData?.has(athleteId);
    const strip = days.map((d) => {
      const ws = onDay(d);
      if (!ws.length) return { date: d, state: 'rest' as DayState };
      if (ws.every((w) => w.completed)) return { date: d, state: 'done' as DayState };
      if (d === today) return { date: d, state: 'today' as DayState };
      // A run that is matched to neither of the day's two workouts: the neutral dot, as below.
      if (ws.some((w) => w.notJudged)) return { date: d, state: 'rest' as DayState };
      // Nobody knows that they missed it: the neutral dot, which every installed app draws. It is no streak either.
      if (noData && d < today) return { date: d, state: 'rest' as DayState };
      return { date: d, state: (d < today ? 'missed' : 'upcoming') as DayState };
    });

    const todays = onDay(today);
    const main = todays.find((w) => !w.completed) ?? todays[0];
    const todayState: BoardToday['state'] = !main ? 'rest' : main.completed ? 'done' : 'notyet';
    const t: BoardToday = main
      ? {
        name: main.name,
        plannedM: mid(main),
        ...plannedRangeFields(main),
        paceMin: main.planned.paceMin ?? null,
        paceMax: main.planned.paceMax ?? null,
        state: todayState,
        actual: main.actual
          ? {
            distanceM: main.actual.distance,
            durationSec: main.actual.movingDuration || main.actual.duration,
            pace: main.actual.averagePace ?? null,
            hr: main.actual.averageHr ?? null,
          }
          : null,
        score: main.execution?.score ?? null,
        direction: main.execution?.direction ?? null,
      }
      : { name: '', plannedM: 0, paceMin: null, paceMax: null, state: 'rest', actual: null, score: null, direction: null };

    const notRead = !known(athleteId, today);
    if (notRead) Object.assign(t, { name: PLAN_NOT_READ, state: 'notyet' }); // "rest" would be an answer

    const second = more.filter((w) => w.date === today);
    if (second.length) {
      t.sameDay = second.map((w) => ({
        name: w.name,
        plannedM: mid(w),
        state: w.completed ? 'done' : 'notyet',
        workoutKey: w.planned.workoutKey,
        actual: w.actual ? { distanceM: w.actual.distance } : null,
        score: w.execution?.score ?? null,
        ...(w.planned.optional ? { optional: true as const } : {}),
      }));
    }

    if (input.withoutPlan) {
      // The run of a day's second workout is said there.
      const taken = new Set([...rows, ...more].flatMap((w) => (w.actual ? [w.actual.id] : [])));
      const free = [...new Map(loose.map((r) => [r.id, r])).values()].filter((r) => !taken.has(r.id) && r.date >= days[0] && r.date <= today);
      const todays = free.filter((r) => r.date === today).map(unplannedRun);
      if (todays.length) t.unplanned = todays;
      runsWithoutPlan.push(...free.map((r) => ({ athleteId, name, date: r.date, ...unplannedRun(r) })));
    }

    const next = onDay(tomorrow)[0];

    // Missed in a row, counting back from yesterday — rest days don't break a streak; the day they came back stops it.
    const back = input.back?.get(athleteId) ?? '';
    let streak = 0;
    for (let i = days.length - 2; i >= 0; i--) {
      if (days[i] < back || !known(athleteId, days[i])) break; // not known ends the count
      const s = strip[i].state;
      if (s === 'rest') continue;
      if (s === 'missed') streak++;
      else break;
    }
    if (!notRead && todayState === 'notyet' && !main?.notJudged && streak > 0) streak++; // today not done yet extends a live streak

    // This plan week's km — the rows of the week that contains today. Done is every run of it, also one that no session
    // claims and one of an optional session, as in the member list and the club's week table (lib/coach/week-km.ts): G-02.
    const weekStart = planWeekStartOf(today);
    const weekEnd = addDaysToDateStr(weekStart, 6);
    const weekRows = planned.filter((w) => !w.notJudged && w.date >= weekStart && w.date <= weekEnd);
    const ends = plannedEndsMetres(weekRows.map((w) => w.planned));
    const weekKm = {
      done: Math.round((rows.reduce((s, w) => s + (w.date >= weekStart && w.date <= weekEnd ? w.actual?.distance ?? 0 : 0), 0)
        + (thisWeek.get(athleteId)?.week.unmatched ?? []).reduce((s, r) => s + (r.distance || 0), 0)) / 100) / 10,
      planned: Math.round(weekRows.reduce((s, w) => s + mid(w), 0) / 100) / 10,
      plannedMin: Math.round(ends.min / 100) / 10,
      plannedMax: Math.round(ends.max / 100) / 10,
    };

    const weekMore = more.filter((w) => tellsWorkoutsApart(w.date) && w.date >= weekStart && w.date <= weekEnd);
    if (weekMore.length) {
      Object.assign(weekKm, { all: {
        done: Math.round((weekKm.done * 1000 + weekMore.reduce((s, w) => s + (w.actual?.distance ?? 0), 0)) / 100) / 10,
        planned: Math.round((weekKm.planned * 1000 + weekMore.filter((w) => isPlanned(w) && !w.notJudged).reduce((s, w) => s + mid(w), 0)) / 100) / 10,
      } });
    }

    const fb = fbByAthlete.get(athleteId) ?? [];
    const reasons: Reason[] = [];
    const inARow = input.missed ? input.missed.get(athleteId) ?? 0 : streak;
    if (inARow >= 2) reasons.push({ kind: 'missedStreak', count: inARow });
    const pain = fb.find((f) => f.pain && f.created_at.slice(0, 10) >= addDaysToDateStr(today, -PAIN_RECENT_DAYS));
    // No pain level here: workout_feedback has none, and `difficulty` is the run's RPE (1–10).
    if (pain) reasons.push({ kind: 'pain', detail: pain.pain_detail, level: null });
    const ask = fb.find((f) => f.wants_feedback && !f.coach_reply);
    if (ask) reasons.push({ kind: 'wantsReply', comment: ask.comment });
    if (t.state === 'done' && t.direction && OFF_PLAN_DIRECTIONS.has(t.direction) && (t.score == null || t.score < OFF_PLAN_SCORE)) {
      reasons.push({ kind: 'offPlan', direction: t.direction, score: t.score });
    }
    if (input.monitoring) {
      const newPain = newPainReason({ today, painReports: input.monitoring.painReports.filter((p) => p.athlete_id === athleteId) });
      if (newPain) reasons.push(newPain);
      const rpeHigh = rpeHighReason({ today, reports: input.monitoring.reports.filter((r) => r.athlete_id === athleteId), feedback: fb });
      if (rpeHigh) reasons.push(rpeHigh);
    }

    trainees.push({
      athleteId,
      name,
      ...(noData ? { notConnected: true as const } : {}),
      today: t,
      tomorrow: next ? { name: next.name, plannedM: mid(next), ...plannedRangeFields(next) } : null,
      strip,
      weekKm,
      lastFeel: fb[0] ? { feel: fb[0].feel, difficulty: fb[0].difficulty } : null,
      reasons,
      ...(thisWeek.get(athleteId)?.noPlan ? { noPlan: true as const } : {}),
      ...(notRead ? { planNotRead: true as const } : {}),
    });

    for (const w of planned) {
      if (w.completed && w.actual && w.date >= days[0]) {
        events.push({ athleteId, name, at: w.date, kind: 'run', text: w.name, score: w.execution?.score ?? null });
      }
    }
    for (const f of fb) {
      if (f.created_at.slice(0, 10) < days[0]) continue;
      if (f.pain) events.push({ athleteId, name, at: f.created_at, kind: 'pain', text: f.pain_detail });
      else if (f.wants_feedback && !f.coach_reply) events.push({ athleteId, name, at: f.created_at, kind: 'reply', text: f.comment });
      else events.push({ athleteId, name, at: f.created_at, kind: 'feedback', text: f.comment });
    }
  }

  // Attention first (most reasons, then a missed streak), then everyone else by name.
  const weight = (x: BoardTrainee) => x.reasons.length * 10 + (x.reasons.some((r) => r.kind === 'pain' || r.kind === 'newPain') ? 5 : 0)
    + (x.reasons.some((r) => r.kind === 'missedStreak') ? 3 : 0);
  trainees.sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name));
  events.sort((a, b) => b.at.localeCompare(a.at));
  runsWithoutPlan.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return { trainees, events: events.slice(0, 15), ...(input.withoutPlan ? { runsWithoutPlan: runsWithoutPlan.slice(0, RUNS_WITHOUT_PLAN_MAX) } : {}) };
}
