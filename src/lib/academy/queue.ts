import type { AcademyWeekReport, AthleteAdherence, WorkoutAdherenceRow } from './report';

// ── The mentor's weekly queue: who to open first ────────────────────────────
//
// The screen this feeds answers one question — of twenty trainees, whose week do I
// look at now? Today that decision is made by scrolling a list of names, which
// means the loudest week and the quietest week get the same amount of attention
// and the mentor runs out of evenings before the list runs out of people.
//
// So the order is the product here, not the layout. Two rules decide it:
//
//  · SILENCE OUTRANKS A NUMBER. A trainee who skipped three of four sessions needs
//    a message more than one who ran 12 s/km fast, however alarming the number
//    looks. A missed session is also the only thing on this screen the data cannot
//    explain on its own — the run tells you how it went, an absence tells you
//    nothing — so it is the one a person has to pick up.
//  · REVIEWED WEEKS LEAVE. Once feedback is sent the row has served its purpose and
//    drops below everything unreviewed, whatever its numbers. A queue that keeps
//    showing you finished work is a list, not a queue.
//
// Everything else is magnitude, in the metric's own unit and with its own sign, so
// the number that ordered the queue is the SAME number the mentor then reads in the
// feedback table's deviation column. If those two ever disagree the queue is lying
// about why a row is at the top.

/** Why a row sits where it does — the queue prints this, so it is not a guess. */
export type QueueReason = 'missed' | 'off_target' | 'unreviewed' | 'reviewed';

export interface QueueWorkout {
  date: string;
  name: string;
  completed: boolean;
  /** An optional session: graded when run, never missed (adherence.ts). */
  optional?: true;
  activityId: string | null;
  /**
   * Signed seconds per kilometre outside the pace band — negative ran faster,
   * positive ran slower, 0 on target (the band and its tolerance), null not gradeable. Measured off
   * `comparedMin`/`comparedMax` (the band the status was judged against) rather
   * than the work band, for the same reason the adherence engine grades on it: a
   * session with a warmup is not slow because of the warmup.
   */
  deviationSec: number | null;
  /** The accuracy percentage the trainee sees on the run itself, or null. */
  score: number | null;
  reviewed: boolean;
  /** A missed session, and somebody on the staff wrote to them after its day (`QueueOptions.staffWroteOn`): no longer asked for. */
  messaged?: true;
  /** Switch `coach_runs_without_plan`: a run no planned workout took, and how far it was. It has no sheet (api/academy/workout is a 404): it opens as a run. */
  unplanned?: true;
  distanceM?: number;
  /** On a day's other workout: which one it is. Absent on the day's own row. */
  workoutKey?: string;
  /** The day's other workouts (report.ts `sameDay`), each with its own run. One review covers the day. */
  sameDay?: QueueWorkout[];
  /** The day's runs do not say whether it was done (same-day.ts): not missed. */
  notJudged?: true;
}

export interface QueueRow {
  athleteId: string;
  name: string;
  plannedCount: number;
  completedCount: number;
  missedCount: number;
  reviewedCount: number;
  /** Sessions run, not yet reviewed — what the mentor is actually being asked for. */
  pendingCount: number;
  /** The one session that explains this row's position. Null on an empty week. */
  headline: QueueWorkout | null;
  reason: QueueReason;
  /** The sort key, exposed so a reader (and a test) can see why one row beat another. */
  urgency: number;
  workouts: QueueWorkout[];
  /** The counts over every workout, when a day has two; the ones above keep one a date. */
  all?: { plannedCount: number; completedCount: number; missedCount: number; notJudgedCount: number };
  /** No week written for them, and the club's is not theirs (report.ts `noPlan`): nothing was answered here. */
  noPlan?: true;
}

export interface QueueWeek {
  weekStart: string;
  weekEnd: string;
  rows: QueueRow[];
  /** Totals for the header — the mentor's own workload, not the club's performance. */
  totals: { athletes: number; pending: number; missed: number; reviewed: number };
}

/**
 * Signed distance from the band this workout's pace was judged against.
 *
 * Deliberately the same shape as the feedback screen's per-step `bandDelta`, one
 * level up: there it is a step against a step's band, here a run against the run's.
 */
export function paceDeviationSec(w: WorkoutAdherenceRow): number | null {
  const { actual, comparedMin, comparedMax, status } = w.pace;
  if (actual == null || comparedMin == null || comparedMax == null) return null;
  // Inside the coach's tolerance the score calls it on target, and so does this.
  if (status === 'on_target') return 0;
  if (actual < comparedMin) return Math.round(actual - comparedMin);
  if (actual > comparedMax) return Math.round(actual - comparedMax);
  return 0;
}

/** Was this run outside the band at all — the question that makes a row "off target". */
function isOffTarget(w: QueueWorkout): boolean {
  return w.deviationSec != null && w.deviationSec !== 0;
}

/**
 * Rank a trainee's week.
 *
 * The bands are wide apart on purpose (1e6 / 1e5 / 1e4) so that no magnitude can
 * ever promote a row past a category: a 40-second deviation must not outrank a
 * missed session, and no combination of numbers may lift a reviewed week above an
 * unreviewed one. Within a band the deviation orders the rows, and a missed count
 * outranks a big number inside the same band for the reason in the module note.
 */
function rank(row: Omit<QueueRow, 'urgency' | 'reason'>): { urgency: number; reason: QueueReason } {
  // Nothing left to do: everything planned was reviewed, or nothing was planned.
  if (row.pendingCount === 0 && row.missedCount === 0) {
    return { urgency: row.reviewedCount > 0 || row.workouts.some(w => w.messaged) ? -1 : -2, reason: 'reviewed' };
  }
  const worst = row.workouts
    .filter(w => !w.reviewed)
    .reduce((m, w) => Math.max(m, Math.abs(w.deviationSec ?? 0)), 0);

  if (row.missedCount > 0) {
    return { urgency: 1e6 + row.missedCount * 1e3 + worst, reason: 'missed' };
  }
  const pendingOffTarget = row.workouts.some(w => !w.reviewed && isOffTarget(w));
  if (pendingOffTarget) return { urgency: 1e5 + worst, reason: 'off_target' };
  // Ran everything, all inside the band, still owed a word. Fast to write and
  // still worth writing — "you did exactly what was asked" is feedback.
  return { urgency: 1e4 + row.pendingCount, reason: 'unreviewed' };
}

/** The session the row's position is about, so the card can show its reason. */
function pickHeadline(workouts: QueueWorkout[], reason: QueueReason): QueueWorkout | null {
  const pending = workouts.filter(w => !w.reviewed && !w.messaged);
  if (reason === 'missed') {
    // The FIRST missed session, not the worst: consecutive misses are one story and
    // the mentor wants to know when it started.
    return pending.filter(w => !w.completed && !w.optional && !w.notJudged).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
  }
  if (reason === 'off_target') {
    return [...pending].sort((a, b) =>
      Math.abs(b.deviationSec ?? 0) - Math.abs(a.deviationSec ?? 0))[0] ?? null;
  }
  const pool = pending.length ? pending : workouts;
  return [...pool].sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}

/**
 * Build the queue from a week's adherence report and the feedback already written.
 *
 * `reviewedKeys` is a set of `reviewKey`s — the caller reads the feedback table
 * once for the whole week rather than once per trainee, which is the difference
 * between one query and twenty.
 */

/** One review: of a run, or of the day when it names none (its run was deleted or synced again). */
export function reviewKey(athleteId: string, date: string, activityId: string | null): string {
  return activityId ? `${athleteId}|${date}|${activityId}` : `${athleteId}|${date}`;
}

/**
 * Was this session reviewed. A run needs its own review or the day's: on a day with two, the
 * review of one says nothing about the other. A session with no run is answered by any review
 * of that day except one of another session's run.
 */
function isReviewed(athleteId: string, w: WorkoutAdherenceRow, all: WorkoutAdherenceRow[], keys: Set<string>): boolean {
  if (keys.has(reviewKey(athleteId, w.date, null))) return true;
  if (w.actual?.id) return keys.has(reviewKey(athleteId, w.date, w.actual.id));
  const others = new Set(all.flatMap(o => (o.date === w.date && o.actual?.id ? [reviewKey(athleteId, w.date, o.actual.id)] : [])));
  const day = `${athleteId}|${w.date}|`;
  return [...keys].some(k => k.startsWith(day) && !others.has(k));
}

export interface QueueOptions {
  /**
   * Israel's today (launch N11). A session dated today or later is not missed yet — the
   * queue counted the whole week's remaining sessions as "החמצה" (24 on a Tuesday morning)
   * and sorted them to the top. Without it every unrun session counts, as before.
   */
  today?: string;
  /**
   * The runs that carry pain or a note asking for feedback: they go first — a trainee
   * reporting pain is more urgent than one who skipped a run.
   */
  flagged?: FlaggedRun[];
  /**
   * The Israel day somebody on the staff last typed in each trainee's thread (R9-06). A session missed before that day is
   * answered: a run that never happened has no review to write. Without it, only a review takes it off, as before.
   */
  staffWroteOn?: Map<string, string>;
  /** Switch `coach_runs_without_plan`: in a week with nothing planned every run waits for a word, not only one with a report. */
  withoutPlan?: boolean;
}

/** A run with a report: which one, and the day it was run (not the day it was planned for). */
export interface FlaggedRun { athleteId: string; activityId: string; date: string }

export function buildQueue(report: AcademyWeekReport, reviewedKeys: Set<string>, opts: QueueOptions = {}): QueueWeek {
  const isPast = (date: string) => !opts.today || date < opts.today;
  const rows: QueueRow[] = report.athletes.map((a: AthleteAdherence) => {
    const unmatched = a.week.unmatched ?? [];
    const runs = [...a.week.workouts.flatMap(w => (w.actual ? [w.actual] : [])), ...unmatched];
    // By the run, so one moved to another day keeps its report. A run the week does not hold
    // (the Garmin or Strava copy it left out) stands for the runs of its day.
    const flaggedIds = new Set((opts.flagged ?? []).filter(f => f.athleteId === a.athleteId).flatMap(f =>
      (runs.some(r => r.id === f.activityId) ? [f.activityId] : runs.filter(r => r.date === f.date).map(r => r.id))));
    const extra = a.week.sameDay ?? [];
    const everyRow = [...a.week.workouts, ...extra];
    const wroteOn = opts.staffWroteOn?.get(a.athleteId);
    const toQueue = (w: WorkoutAdherenceRow): QueueWorkout => ({
      date: w.date,
      name: w.name,
      completed: w.completed,
      ...(w.planned?.optional ? { optional: true as const } : {}),
      ...(w.notJudged ? { notJudged: true as const } : {}),
      activityId: w.actual?.id ?? null,
      // A missed session has no pace to be outside a band, and calling that `0`
      // would file it as "ran it perfectly".
      deviationSec: w.completed ? paceDeviationSec(w) : null,
      score: w.execution?.score ?? null,
      reviewed: isReviewed(a.athleteId, w, everyRow, reviewedKeys),
      ...(wroteOn && !w.completed && isPast(w.date) && wroteOn > w.date ? { messaged: true as const } : {}),
    });
    const workouts: QueueWorkout[] = a.week.workouts.map(w => {
      const sameDay = extra.filter(x => x.date === w.date).map(x => ({ ...toQueue(x), workoutKey: x.planned.workoutKey }));
      return { ...toQueue(w), ...(sameDay.length ? { sameDay } : {}) };
    });
    // A run no session claimed is not the coach's to answer, unless it reports pain or asks for a word (with no plan, every run is one),
    // or, with the switch, the week has no plan at all: then no other row would ever say that they ran.
    const everyRun = !!opts.withoutPlan && !everyRow.length;
    for (const r of unmatched) {
      if (!everyRun && !flaggedIds.has(r.id)) continue;
      workouts.push({
        date: r.date, name: 'ריצה לא מתוכננת', completed: true, activityId: r.id, deviationSec: null, score: null,
        ...(opts.withoutPlan ? { unplanned: true as const, distanceM: r.distance || 0 } : {}),
        reviewed: reviewedKeys.has(reviewKey(a.athleteId, r.date, null)) || reviewedKeys.has(reviewKey(a.athleteId, r.date, r.id)),
      });
    }

    const base = {
      athleteId: a.athleteId,
      name: a.name,
      plannedCount: a.week.plannedCount,
      completedCount: a.week.completedCount,
      missedCount: workouts.filter(w => !w.completed && !w.optional && !w.notJudged && !w.reviewed && !w.messaged && isPast(w.date)).length,
      reviewedCount: workouts.filter(w => w.reviewed).length,
      pendingCount: workouts.filter(w => w.completed && !w.reviewed).length,
      workouts,
      headline: null as QueueWorkout | null,
    };
    // Another workout of the day that was missed is a reason too, and is the one named. One nobody can judge is not.
    const missedToo = extra.filter(w => !w.completed && !w.notJudged && !w.planned.optional && isPast(w.date))
      .map(w => ({ ...toQueue(w), workoutKey: w.planned.workoutKey })).filter(w => !w.reviewed && !w.messaged);
    const missedCount = base.missedCount + missedToo.length;
    const all = a.week.all && {
      plannedCount: a.week.all.plannedCount,
      completedCount: a.week.all.completedCount,
      missedCount,
      notJudgedCount: a.week.all.notJudgedCount,
    };
    const seen = [...workouts, ...missedToo];
    const ranked = rank({ ...base, missedCount });
    const waiting = workouts.filter(w => w.completed && !w.reviewed && w.activityId != null && flaggedIds.has(w.activityId));
    // Above every band, reason unchanged (it is what the card says).
    const urgency = waiting.length ? ranked.urgency + 1e7 : ranked.urgency;
    const reason = ranked.reason;
    const headline = waiting.sort((x, y) => y.date.localeCompare(x.date))[0] ?? pickHeadline(seen, reason);
    return { ...base, urgency, reason, headline, ...(all ? { all } : {}), ...(a.noPlan ? { noPlan: true as const } : {}) };
  });

  // Name as the tiebreak, not insertion order: the roster comes back in whatever
  // order the table felt like, so two identical weeks would swap places between
  // refreshes and the mentor would lose their place in their own queue.
  rows.sort((x, y) => y.urgency - x.urgency || x.name.localeCompare(y.name, 'he'));

  return {
    weekStart: report.weekStart,
    weekEnd: report.weekEnd,
    rows,
    totals: {
      athletes: rows.length,
      pending: rows.reduce((n, r) => n + r.pendingCount, 0),
      missed: rows.reduce((n, r) => n + r.missedCount, 0),
      reviewed: rows.reduce((n, r) => n + r.reviewedCount, 0),
    },
  };
}
