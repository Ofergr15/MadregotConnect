/** The payload of GET /api/academy/week-board — screen 4 and 5 of the workout book v3. */

import type { AwayFields } from '@/lib/athletes/away';
import type { WorkoutStep } from '@/lib/ai/types';
import type { Compliance, WeekTotals } from './compliance';
import type { OffLine, PlannedRangeFields, RowExcuse } from './board';
import type { TestState } from './test-state';
import type { RowMarks } from './board-server';
import type { DataFeed, FeedProvider } from './data-feed';
import type { DayPain, DayRpe } from './monitoring';

/** `plannedMinM`… (PlannedRangeFields): only on a session the coach wrote as a range. */
export interface WeekBoardWorkout extends PlannedRangeFields {
  date: string;
  dayOfWeek: number;
  name: string;
  compliance: Compliance;
  plannedM: number | null;
  actualM: number | null;
  plannedSec: number | null;
  actualSec: number | null;
  /** The work band's centre as planned, and what was run, sec/km. */
  plannedPace: number | null;
  actualPace: number | null;
  /**
   * The ends of that band (min = the faster one), only when every work step asks for this one band and it is wider than
   * one pace. Absent on an older payload, and on a session of two paces: between them is nothing the coach asked for.
   */
  plannedPaceMin?: number | null;
  plannedPaceMax?: number | null;
  /** Delivered to Garmin (a `workout_deliveries` success for that date). */
  onWatch: boolean;
  /** When it was sent, by our own record (`watch_sent_date`). With `onWatch` only; absent = not said. */
  sentAt?: string;
  /** The planned steps at this trainee's own paces — what their watch was given. */
  steps: WorkoutStep[];
  note: string | null;
  activityId: string | null;
  // ── trainee-experience-v2 screen 2 (all optional: an older payload, and the coach's
  //    screen, read without them) ──
  /** ⚡ of the run (activity_loads), rounded. Null: not run, or no load could be priced. */
  load?: number | null;
  /** ⚡ the plan asks for, at the threshold valid today (the same number /api/academy/load sums). */
  plannedLoad?: number | null;
  /** The footer: 🙂 feel, 💬 count, 🏅 PR bucket — only the true ones. */
  marks?: RowMarks;
  /** "▼ 6.2 ק״מ במקום 8", on a session run a bit or far off the plan. */
  offLine?: OffLine | null;
  /** The trainee's own note on the run (the questionnaire's free text). */
  comment?: string | null;
  /** The effort this session asks for, RPE 1–10 as a band (lib/academy/planned-effort.ts). Optional: older payloads. */
  plannedRpe?: { min: number; max: number } | null;
  /** An optional session ("ערב - אופציה"): not counted in the week's planned load. */
  optional?: boolean;
  /** Why a session not run is not "לא בוצע" (board.ts `RowExcuse`). */
  excuse?: RowExcuse;
  /**
   * FX-1 (lib/academy/strength-rows-server.ts, the same fields as GET api/academy/me rows): the planned
   * session's type, 'strength' for a strength session; on a strength row closed by a logged strength session,
   * that session's id and length. Absent = not known / not done / strength_training off for the caller.
   */
  kind?: string;
  strengthActivityId?: string;
  strengthDurationSec?: number;
  /**
   * Flag `academy_monitoring_v1` (lib/academy/monitoring.ts): the trainee's reported RPE for the day —
   * the self-report (`source: 'report'`) wins over the run questionnaire (`'feedback'`). Null: nothing
   * reported. ABSENT (not null) when the flag is off for the caller.
   */
  rpe?: DayRpe | null;
  /** Same flag: the day's pain (self-report, run questionnaire, pain_reports opened that day). Null: none. */
  pain?: DayPain | null;
  /**
   * The day's other workouts, each graded by its own run (S54). The list itself keeps one row a date, which
   * the apps key by. `workoutKey` (GET api/academy/workout opens one by it) is on these only. `notJudged`: the day's one
   * run may have been both workouts, or is matched to neither, so this one is neither done nor missed.
   */
  sameDay?: WeekBoardWorkout[];
  workoutKey?: string;
  notJudged?: true;
}

/** Do all the work steps ask for one and the same pace band? The steps adherence.ts takes its band from. */
export function oneWorkPace(steps: WorkoutStep[]): boolean {
  const flat = (list: WorkoutStep[]): WorkoutStep[] => list.flatMap(s => (s.repeatSteps?.length ? flat(s.repeatSteps) : [s]));
  const paced = flat(steps).filter(s => s.targetType === 'pace' && s.targetPaceMinPerKm);
  const work = paced.filter(s => s.type === 'interval' || s.type === 'active');
  const bands = (work.length ? work : paced).map(s => `${s.targetPaceMinPerKm}-${s.targetPaceMaxPerKm || s.targetPaceMinPerKm}`);
  return new Set(bands).size === 1;
}

/**
 * Seconds the run's pace is outside the plan, from the end that was missed (minus = faster). 0: between the band's
 * ends, within 5 s of its middle, or nothing to compare. The app's coach week follows the same rule.
 */
export function paceOff(w: Pick<WeekBoardWorkout, 'plannedPace' | 'actualPace' | 'plannedPaceMin' | 'plannedPaceMax'>): number {
  if (!w.actualPace || !w.plannedPace) return 0;
  const fast = Math.min(w.plannedPace - 5, w.plannedPaceMin || Infinity);
  const slow = Math.max(w.plannedPace + 5, w.plannedPaceMax || 0);
  return w.actualPace < fast ? w.actualPace - fast : w.actualPace > slow ? w.actualPace - slow : 0;
}

/** A run no session claimed: its own row, counted in the done totals. */
export interface WeekBoardUnplanned {
  activityId: string;
  date: string;
  distanceM: number | null;
  durationSec: number | null;
  load: number | null;
  /** It is the run of a `sameDay` workout: a reader that shows those leaves it out here. */
  sameDay?: true;
  /**
   * Switch `coach_runs_without_plan`, the coach's view only: what the trainee said of this run in its questionnaire, as on a
   * workout row (`marks.feel`, `comment`, and with `academy_monitoring_v1` `rpe` and `pain`). Absent = nothing said, or not shown.
   */
  feel?: number;
  comment?: string;
  rpe?: DayRpe;
  pain?: DayPain;
}

/** A day of the week with nothing planned: a thin "מנוחה" row. */
export interface WeekBoardRestDay {
  date: string;
  rest: true;
  /** Flag `academy_monitoring_v1`, as on a workout row (a run on a rest day, a pain report). Absent when off. */
  rpe?: DayRpe | null;
  pain?: DayPain | null;
}

/** With the trainee being out, or a break ahead (lib/athletes/away). */
export interface WeekBoard extends AwayFields {
  /**
   * The coach's view only: the GROUP's session of each day of this week (the club week in the
   * trainee's lane), one quiet line under the day — "לקחת את של הקבוצה ולהתאים".
   */
  groupDays?: Array<{ date: string; name: string }>;
  /** Beside empty `groupDays`: the club's week is not this trainee's, who is in no pack. Absent otherwise. */
  groupWeekNotTheirs?: true;
  /** Beside `groupWeekNotTheirs`: whether the club's week may be copied to them. */
  clubWeekCopy?: boolean;
  /**
   * With `clubWeekCopy: true`: the club's published week, day by day, and which version it is. The copy is asked for with
   * this `version` (copy-week, `clubVersion`). null = no published week.
   */
  clubWeek?: { version: string; days: Array<{ date: string; name: string }> } | null;
  weekStart: string;
  weekEnd: string;
  today: string;
  athlete: { id: string; name: string };
  /** The trainee's own availability could not be read: not "active". */
  availabilityUnread?: true;
  coachName: string | null;
  /** The coach's gender, for the verbs that name them ("Rina מקבלת התראה"). Optional: older payloads. */
  coachGender?: string | null;
  /** The trainee's 30-minute threshold — what the steps are drawn against. Null: no test. */
  thresholdSec: number | null;
  /** The threshold the steps' paces were written for: the trainee's own, or a club lane's. */
  referenceSec: number;
  /** No plan of their own this week — the board shows the senior groups' week. */
  fromClub: boolean;
  totals: WeekTotals & {
    /** The low and high ends of `plannedKm`: apart only when a session was written as a range. */
    plannedKmMin?: number;
    plannedKmMax?: number;
    /** ⚡ planned this week and done so far (v2; absent on an older payload). */
    plannedLoad?: number | null;
    doneLoad?: number | null;
    /** With the days' second workouts, when there are any. The totals above keep one workout a date. */
    all?: WeekTotals & { plannedLoad: number | null };
  };
  workouts: WeekBoardWorkout[];
  /** The days with no session (v2). Empty when the week has no plan at all. */
  restDays?: WeekBoardRestDay[];
  /** The load numbers mean something yet (lib/academy/pmc.ts loadStatus is `ok`): the ⚡ tile shows. */
  loadOk?: boolean;
  /** Runs no session claimed (v2). */
  unplanned?: WeekBoardUnplanned[];
  /** What the tests allow (test-state.ts): screen 4's "צריך טסט" line. */
  test?: TestState;
  /** A workout can reach the watch (Garmin connected): else 4 says it won't. */
  canWatch?: boolean;
  /** Their plan is written outside the system (watch/monitor-only.ts): the screens say nothing about the watch. Absent = no mark. */
  monitorOnly?: true;
  /**
   * The run feed stopped (failed or stale) within or before this week: the tiles' "done"
   * side is not the whole truth, and the board says so (missing-data rule). Null when runs
   * are arriving, or the week ended before the feed stopped.
   */
  feedGap?: Extract<DataFeed, { kind: 'failed' | 'stale' }> | null;
  /** Staff only, while `coach_trainee_last_sync` is on: when the watch (or Strava) last answered, runs or not. null = never, or nothing is connected. */
  lastSync?: { provider: FeedProvider; at: string } | null;
  /** athletes.academy_joined_on. */
  joinedOn?: string | null;
  canPlan: boolean;
  /** Staff only: which week of the trainee's own this is ('' = none), to send back when the club's week is written over it (copy-week). */
  weekVersion?: string;
  /** Staff only: a week of this trainee is written and not out (a draft, one with a time, one taken back). Absent = not read. */
  weekDraft?: boolean;
  /** Some RPE or pain of this week was not read: an empty cell is not "nothing reported". Absent otherwise. */
  monitoringMissing?: true;
  /** What the trainee said of this week's runs (feel, note) was not read: a row without it is not "nothing said". Absent otherwise. */
  marksMissing?: true;
  /** The 💬 (the coach's reviews, or the thread) or the records of this week were not read: no 💬 or 🏅 is not "none", and a 💬 may be too low. Its own mark: apps say `marksMissing` as "reports". */
  otherMarksMissing?: true;
  /** Which of them `otherMarksMissing` is about; there exactly when it is. */
  otherMarksParts?: Array<'reviews' | 'records'>;
}
