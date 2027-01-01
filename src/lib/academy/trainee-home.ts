// The trainee's academy home, as pure functions.
//
// Everything here is a decision the screen makes about numbers it was handed —
// what a week row's ring says, which three tiles today's session gets, what the
// km chart's average is, what "weeks in a row" counts — so it is all here, tested,
// and the route and the component only move data. No DB, no clock (every function
// that needs "today" is given it), no next-intl (copy is Hebrew, as in the sibling
// academy components).

import type { TestState } from './test-state';
import { isDone, type BoardRow, type PlannedRangeFields, type RowExcuse } from './board';
import type { Compliance } from './compliance';
import type { AllWorkouts } from './same-day';
import type { PaceUpdateCard } from './coach-tools-payload';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import type { StepUnits } from '@/lib/plans/step-display';
import { stepLength } from '@/lib/plans/workout-line';
import { GOAL_KIND_LABELS, distanceForKind, goalProgress, goalTimeText, type GoalKind } from './goal';
import { effectiveOffsetSec, isOpenedPack, type AcademyBand } from './bands';
import { ZONE_INTENSITY, resolveIntensity } from './library';
import { paceVerdict, type PaceVerdict } from './pace-verdict';

export const HE_UNITS: StepUnits = { km: 'ק״מ', m: 'מ׳', sec: 'שנ׳', min: 'דק׳' };

// ── The API payload ─────────────────────────────────────────────────────────
// Shared by /api/academy/me (which builds it) and AcademyMyView (which draws it),
// so the two cannot disagree about a field name.

/** What a row's status mark at the end says. */
export type RowStatus =
  | { kind: 'done'; score: number | null }
  /**
   * `rangePct`: only on a range the coach wrote, the percent of its low end. Print it beside both ends
   * (`plannedMinM`–`plannedMaxM`); `pct` belongs beside `plannedM`, the middle, as older apps print it.
   */
  | { kind: 'partial'; pct: number; rangePct?: number }
  | { kind: 'missed' }
  | { kind: 'upcoming' };

export interface StepTile {
  kind: 'warmup' | 'main' | 'cooldown';
  label: string;
  /** sec/km, the pace printed big under the label. */
  pace: number | null;
}

/** `plannedMinM`… (PlannedRangeFields): only on a session the coach wrote as a range. */
export interface HomeWorkout extends PlannedRangeFields {
  date: string;
  name: string;
  status: RowStatus;
  /** Metres. Planned is the mid-point of the plan's range. */
  plannedM: number;
  actualM: number | null;
  plannedDurationSec: number | null;
  /** The pace the sub-line prints, already judged by the pace rule (null verdict = no target). */
  pace: { actual: number; verdict: PaceVerdict | null } | null;
  /** The pace the plan asks for, for an upcoming row's sub-line. */
  plannedPace: number | null;
  /** The coach wrote feedback on this day — the 💬 chip. */
  hasFeedback: boolean;
  /** A past day not run, and nothing is connected (no-data-server.ts): nobody knows, so `status` is "upcoming", not "missed". */
  noData?: true;
  /** Up to three tiles; only sent for today's row. */
  steps?: StepTile[];
  /**
   * FX-1: the planned session's type (session-summary classifyWorkout: easy, tempo, intervals…),
   * or 'strength' for a strength session (strength-adherence isStrengthSession). Optional: an older
   * app ignores it.
   */
  kind?: string;
  /**
   * FX-1: a strength row closed by a logged strength session — that session's activity id and length,
   * by the planned-day-or-next rule (strength-adherence strengthVerdicts, the week's MyWeek rule).
   * Absent when not a strength row, not done, or the strength_training feature is off for the caller.
   */
  strengthActivityId?: string;
  strengthDurationSec?: number;
  /** Why a session not run is not "לא בוצע", as on the week board. `status` still says "missed", for older apps. */
  excuse?: RowExcuse;
  /** The week board's colour of this session. Absent: a read it needs failed, so it is not known. */
  compliance?: Pick<Compliance, 'color' | 'caret'>;
  /**
   * The day's other workouts, each with its own run (S54). The list keeps one row a date, which the apps key
   * by. On these only: the key GET api/academy/workout opens one by, and whether it is optional. `notJudged`:
   * the day's one run may have been both, or is matched to neither.
   */
  sameDay?: HomeWorkout[];
  workoutKey?: string;
  optional?: true;
  notJudged?: true;
}

export interface HomePaces {
  bandNumber: number | null;
  easy: number;
  tempo: number;
  threshold: number;
  interval: number;
  /** Where the threshold came from — the band's own pace, or the trainee's latest test. */
  source: 'band' | 'test';
}

export interface HomeGoal {
  title: string;
  subtitle: string | null;
  daysLeft: number | null;
  /** The goal module's banner (migration 148): the race day, and where today is in its block. */
  raceDate?: string | null;
  /** false = a goal with a day and no race name: it stays on the page when the day is over, with no count. Missing = named. */
  named?: boolean;
  dateIsEstimate?: boolean;
  goalTime?: string | null;
  week?: number;
  totalWeeks?: number;
  weeksToBlock?: number;
}

export interface HomeKmWeek {
  weekStart: string;
  km: number;
  /** What the plan asked for that week — absent on an older payload. */
  plannedKm?: number;
  /** Its low and high ends: apart only when a session was written as a range. */
  plannedKmMin?: number;
  plannedKmMax?: number;
  /** With the days' second workouts, when the week has any (S54). `plannedKm` keeps one a date. */
  all?: { plannedKm: number };
}

export interface HomeJourney {
  monthsWithUs: number | null;
  runs: number;
  km: number;
  /** 0..100, null when nothing was planned yet. */
  planPct: number | null;
  streakWeeks: number;
  /** The two above over every workout, when a day has two (S54). */
  all?: { planPct: number | null; streakWeeks: number };
  longestKm: number | null;
}

export interface HomeRaceResult {
  name: string;
  raceDate: string;
  distanceKm: number | null;
  goalTimeSec: number | null;
  /** The watch run on race day that looks like the race, when there is one. */
  run: { activityId: string; km: number; sec: number } | null;
}

/** A run no workout of the week claimed. `sameDay`: it is the run of one of a day's other workouts, already a row of its own. */
export interface HomeUnplanned { activityId: string; date: string; distanceM: number | null; sameDay?: true }

export interface TraineeHome {
  isMember: boolean;
  weekStart: string;
  /** What could not be read. 'history': `km.weeks`, `journey.planPct` and `journey.streakWeeks` are not known, not zero.
   *  'coaches': `coach` and `coaches` hold only what is known; empty is not "no coach". */
  missing?: Array<'history' | 'coaches'>;
  /** Their own "beep when I leave the pace" (pace-alerts.ts): null = never asked, which is off. Missing = not offered, or not read. */
  paceAlertsPref?: boolean | null;
  /** false = the academy stopped the beeps for everybody, whatever they chose; null = its setting was not read. */
  paceAlertsAllowed?: boolean | null;
  /** What the tests allow (test-state.ts): 7ג's "ממתין לאישור", "צריך טסט של 30 דקות", "טסט ישן". */
  test?: TestState;
  athlete?: {
    athleteId: string; name: string; avatarUrl: string | null; hasWatch: boolean; hasGarmin?: boolean;
    /** For the gendered copy of the progress screens (migration 057); null when unsaid. */
    gender?: 'female' | 'male' | null;
    /** Only when a coach is looking (the header's call / WhatsApp); never on the trainee's own home. */
    phone?: string | null;
  };
  coach?: { id: string; name: string; avatarUrl: string | null } | null;
  /**
   * EVERY coach of this trainee (migration 135), first = `coach`. Absent on an
   * older payload; then `coach` alone is the list.
   */
  coaches?: Array<{ id: string; name: string; avatarUrl: string | null }>;
  unread?: number;
  goal?: HomeGoal | null;
  /** The race has been run and the home asks "איך היה?" (goal module G5). */
  raceResult?: HomeRaceResult | null;
  paces?: HomePaces | null;
  km?: { weeks: HomeKmWeek[]; plannedKm: number; plannedKmMin?: number; plannedKmMax?: number; avgKm: number | null };
  /** `all`: the counts and the planned km over every workout, when a day has two; the two above keep one a date. */
  week?: { plannedCount: number; completedCount: number; workouts: HomeWorkout[]; all?: AllWorkouts & { plannedKm: number }; unplanned?: HomeUnplanned[] };
  journey?: HomeJourney;
  /** "<coach> עדכן את הקצבים שלך" — the newest pace update, while fresh (migration 141). */
  paceUpdate?: PaceUpdateCard | null;
  /** The band's "מה זה אומר" (bands.ts bandMeaning), the line under its name. */
  bandMeaning?: string | null;
}

// ── A week row ──────────────────────────────────────────────────────────────

/**
 * The mark at the end of a workout row.
 *
 * `partial` is decided by the adherence engine's own distance verdict ('under' =
 * below the planned range by more than the manager's tolerance), so a run the
 * compliance table calls short is short here — the percentage is of the planned
 * mid-point, which is what "6.2 מתוך 10" on the same row reads as.
 */
export function rowStatus(input: {
  date: string;
  today: string;
  completed: boolean;
  distanceStatus: string;
  distancePct: number | null;
  /** adherence `distance.rangePct`. */
  distanceRangePct?: number;
  score: number | null | undefined;
  /** Nothing connected (no-data-server.ts): a past day without a run is not known to be missed. */
  noData?: boolean;
}): RowStatus {
  if (!input.completed) return input.date < input.today && !input.noData ? { kind: 'missed' } : { kind: 'upcoming' };
  if (input.distanceStatus === 'under' && input.distancePct != null) {
    const percent = (share: number) => Math.max(0, Math.min(99, Math.round(share * 100)));
    return {
      kind: 'partial', pct: percent(input.distancePct),
      ...(input.distanceRangePct != null ? { rangePct: percent(input.distanceRangePct) } : {}),
    };
  }
  return { kind: 'done', score: input.score ?? null };
}

/**
 * The week board's grade of a row (board.ts `boardRow`), without what could only be guessed: "not done" when a read
 * that could excuse it failed (`unread.excuse`), and the colour of a run when its planned size was not read (`unread.size`).
 */
export function rowGradeFields(
  row: Pick<BoardRow, 'excuse' | 'compliance'>,
  unread: { excuse: boolean; size: boolean },
): Pick<HomeWorkout, 'excuse' | 'compliance'> {
  const { color, caret } = row.compliance;
  const guessed = isDone(color) ? unread.size : color === 'red' && unread.excuse;
  return {
    ...(row.excuse ? { excuse: row.excuse } : {}),
    ...(guessed ? {} : { compliance: { color, caret } }),
  };
}

/**
 * Which pace a row's sub-line prints, and against what.
 *
 * A continuous run is judged on its whole-run average against the band the
 * adherence engine graded (`compared*`, set only when one pace covers the run). A
 * structured session is judged on its WORK pace — the reps — because the
 * whole-run average of an interval day is mostly the jog between them. With
 * neither, the average is printed with no verdict: no target is not "on plan".
 */
export function rowPace(input: {
  averagePace: number | null;
  comparedMin: number | null;
  comparedMax: number | null;
  workPace?: { actual: number; min: number; max: number } | null;
  toleranceSec: number;
}): HomeWorkout['pace'] {
  if (input.averagePace != null && input.comparedMin != null) {
    return {
      actual: input.averagePace,
      verdict: paceVerdict(input.averagePace, input.comparedMin, input.comparedMax, input.toleranceSec),
    };
  }
  if (input.workPace) {
    return {
      actual: input.workPace.actual,
      verdict: paceVerdict(input.workPace.actual, input.workPace.min, input.workPace.max, input.toleranceSec),
    };
  }
  return input.averagePace != null && input.averagePace > 0 ? { actual: input.averagePace, verdict: null } : null;
}

/** The seven dates of a plan week, Sunday first. */
export function weekDates(weekStart: string): string[] {
  const out: string[] = [];
  const d = new Date(`${weekStart}T12:00:00Z`);
  for (let i = 0; i < 7; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

// ── Today's steps ───────────────────────────────────────────────────────────

const isRest = (s: WorkoutStep) => s.type === 'rest' || s.type === 'recovery';

function stepPace(s: WorkoutStep): number | null {
  if (s.targetType !== 'pace' || !s.targetPaceMinPerKm) return null;
  const max = s.targetPaceMaxPerKm || s.targetPaceMinPerKm;
  return Math.round((s.targetPaceMinPerKm + max) / 2);
}

const TILE_UNITS = { ...HE_UNITS, openAlone: 'עד לחיצה על הקפה' };
const tileLength = (s: WorkoutStep) => stepLength(s, TILE_UNITS);

/**
 * Today's session as at most three tiles, side by side: warm-up · the main set ·
 * cool-down. Empty for a session with nothing to split (one continuous step) —
 * the row's own sub-line already says "10 ק״מ · 5:40" and a single tile would
 * repeat it.
 */
export function stepTiles(workout: Pick<ParsedWorkout, 'steps'>): StepTile[] {
  const steps = workout.steps || [];
  const warm = steps.find((s) => s.type === 'warmup' && !s.repeatCount);
  const cool = [...steps].reverse().find((s) => s.type === 'cooldown' && !s.repeatCount);
  const block = steps.find((s) => s.repeatCount && s.repeatSteps?.length);

  let main: StepTile | null = null;
  if (block) {
    const legs = block.repeatSteps || [];
    const work = legs.find((l) => !isRest(l)) || legs[0];
    const rest = legs.find(isRest);
    const restText = rest && tileLength(rest) ? ` · ${rest.type === 'recovery' ? 'התאוששות' : 'מנוחה'} ${tileLength(rest)}` : '';
    main = { kind: 'main', label: `${block.repeatCount} × ${tileLength(work)}${restText}`, pace: stepPace(work) };
  } else {
    const work = steps.find((s) => (s.type === 'active' || s.type === 'interval') && s !== warm && s !== cool);
    if (work) main = { kind: 'main', label: tileLength(work) || 'ריצה', pace: stepPace(work) };
  }

  const tiles: StepTile[] = [];
  if (warm) tiles.push({ kind: 'warmup', label: `חימום ${tileLength(warm)}`.trim(), pace: stepPace(warm) });
  if (main) tiles.push(main);
  if (cool) tiles.push({ kind: 'cooldown', label: `שחרור ${tileLength(cool)}`.trim(), pace: stepPace(cool) });
  return tiles.length >= 2 ? tiles : [];
}

/** The single pace a planned session is "at", for an upcoming row: the work pace's mid-point. */
export function plannedPaceOf(paceMin: number | null | undefined, paceMax: number | null | undefined): number | null {
  if (!paceMin) return null;
  return Math.round((paceMin + (paceMax || paceMin)) / 2);
}

// ── The km chart ────────────────────────────────────────────────────────────

/**
 * The dashed average line: over the weeks BEFORE the last one. The last bar is
 * the week in progress, and averaging a Tuesday's 14 km into a season of full
 * weeks drags the line down every Monday. Weeks before the trainee had run at all
 * (leading zeros — before they joined) are left out for the same reason.
 */
export function kmAverage(weeks: HomeKmWeek[]): number | null {
  const done = weeks.slice(0, -1);
  const first = done.findIndex((w) => w.km > 0);
  if (first < 0) return null;
  const span = done.slice(first);
  return Math.round((span.reduce((sum, w) => sum + w.km, 0) / span.length) * 10) / 10;
}

// ── The journey ─────────────────────────────────────────────────────────────

export const STREAK_THRESHOLD = 0.8;

/**
 * "% of plan done" and "weeks in a row ≥80%", over the weeks the trainee was
 * actually planned for.
 *
 * The streak counts back from the last COMPLETE week: the week in progress has not
 * had its chance yet, so it neither breaks a streak nor joins one. A week with no
 * plan at all (a holiday, a coach who skipped publishing) is stepped over rather
 * than counted as a break — the trainee did not miss it.
 */
export function journeyPlanStats(
  weeks: Array<{ weekStart: string; plannedCount: number; completedCount: number }>,
  currentWeekStart: string,
): { planPct: number | null; streakWeeks: number } {
  const past = weeks.filter((w) => w.weekStart <= currentWeekStart);
  const planned = past.reduce((n, w) => n + w.plannedCount, 0);
  const completed = past.reduce((n, w) => n + Math.min(w.completedCount, w.plannedCount), 0);

  let streakWeeks = 0;
  const finished = past.filter((w) => w.weekStart < currentWeekStart).sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  for (const w of finished) {
    if (w.plannedCount === 0) continue;
    if (w.completedCount / w.plannedCount >= STREAK_THRESHOLD) streakWeeks += 1;
    else break;
  }
  return { planPct: planned ? Math.round((completed / planned) * 100) : null, streakWeeks };
}

/** Months between two YYYY-MM-DD days, to the nearest half — "3.5 חודשים איתנו". */
export function monthsBetween(from: string | null | undefined, to: string): number | null {
  if (!from) return null;
  const days = (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from.slice(0, 10)}T12:00:00Z`)) / 86_400_000;
  if (!Number.isFinite(days) || days < 0) return null;
  return Math.round((days / 30.44) * 2) / 2;
}

// ── Goal and paces ──────────────────────────────────────────────────────────

/**
 * The goal card: the race in the trainee's words, what they are training for,
 * and the countdown. No race → the goal alone. Nothing said at all → no card.
 *
 * There is no goal TIME in the characterization (the call records the race, the
 * date and the goal type), so the subtitle is the goal type and, when the band
 * states one, the band's own goal — "sub-3", "סביב 3:30".
 */
export function goalCard(
  c: ({ goalType: GoalKind | null; targetRace: string | null; targetRaceDate: string | null; goalTimeSec?: number | null; distanceKm?: number | null; dateIsEstimate?: boolean }) | null | undefined,
  band: Pick<AcademyBand, 'goal' | 'paceProfile'> | null | undefined,
  today: string,
): HomeGoal | null {
  const goalLabel = c?.goalType ? GOAL_KIND_LABELS[c.goalType] ?? null : null;
  // The trainee's own goal time (migration 144) is theirs; the band's is the group's.
  // The band's goal is a MARATHON time ("SUB 3:30"): beside a half-marathon or 10 km goal it
  // was a wrong number (launch N30), so it is shown only for a marathon goal or none named.
  const marathonGoalOk = !c?.goalType || c.goalType === 'full';
  // A band goal written as a marathon time (2-6 hours, "SUB 3:30") is not a half's or a 10 km's.
  const marathonish = (g: string | null | undefined) => !!g && /(^|\D)[2-6]:[0-5]\d(\D|$)/.test(g);
  const bandGoal = (c?.goalTimeSec ? goalTimeText(c.goalTimeSec) : null)
    || (marathonGoalOk ? band?.paceProfile?.marathonGoal || null : null)
    || (marathonGoalOk || !marathonish(band?.goal) ? band?.goal || null : null);
  const race = c?.targetRace || null;
  if (!race && !goalLabel) return null;

  let daysLeft: number | null = null;
  if (c?.targetRaceDate) {
    const d = Math.round((Date.parse(`${c.targetRaceDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
    if (Number.isFinite(d) && d >= 0) daysLeft = d;
  }

  if (race) {
    const parts = [goalLabel, bandGoal].filter(Boolean) as string[];
    const block = c?.targetRaceDate && daysLeft != null ? goalProgress(c.targetRaceDate, today, c.distanceKm ?? distanceForKind(c.goalType)) : null;
    return {
      title: race, subtitle: parts.length ? `היעד: ${parts.join(' · ')}` : null, daysLeft,
      raceDate: c?.targetRaceDate ?? null,
      dateIsEstimate: !!c?.dateIsEstimate,
      goalTime: c?.goalTimeSec ? goalTimeText(c.goalTimeSec) : null,
      ...(block ? { week: block.week, totalWeeks: block.totalWeeks, weeksToBlock: block.weeksToBlock } : {}),
    };
  }
  // The day goes out beside its count, so a copy the phone saved yesterday counts right today. Only while the count does: a
  // date with no count makes the page (and the apps in people's hands) take the whole goal down.
  return {
    title: goalLabel as string, subtitle: bandGoal ? `היעד: ${bandGoal}` : null, daysLeft,
    ...(c?.targetRaceDate && daysLeft != null ? { raceDate: c.targetRaceDate, named: false } : {}),
  };
}

/** The mid-point of a named effort, sec/km, for a threshold pace. */
function zonePace(thresholdSec: number, zone: keyof typeof ZONE_INTENSITY): number {
  const { min, max } = resolveIntensity(thresholdSec, ZONE_INTENSITY[zone]);
  return Math.round((min + max) / 2);
}

/**
 * The four paces on the trainee's home, resolved for THIS trainee.
 *
 * The band's own threshold pace first (`pace_profile.thresholdPaceSec`), moved by
 * how far this trainee's override sits from the band's offset — the band's paces
 * are written for the band's offset, so an athlete set 10 s/km slower than their
 * band runs every one of them 10 s/km slower. Failing that, the trainee's own
 * latest approved test, which IS their threshold and needs no shifting. Neither →
 * null, and the row is not drawn: a pace invented here would be a number on the
 * screen the coach never gave.
 *
 * The four efforts come off `ZONE_INTENSITY` — the same table the workout book
 * resolves a library step through, so "קל 5:40" here is the pace a book workout
 * would put on the watch.
 */
export function resolveTraineePaces(input: {
  band: Pick<AcademyBand, 'bandNumber' | 'paceProfile'> | null | undefined;
  athleteOffsetSec: number | null | undefined;
  testThresholdSec: number | null | undefined;
}): HomePaces | null {
  const band = input.band ?? null;
  const bandThreshold = band?.paceProfile?.thresholdPaceSec;
  let threshold: number | null = null;
  let source: HomePaces['source'] = 'band';
  // Ofer, 2026-10-20: the trainee's own number first — an approved 30-minute test, else the
  // coach's baseline (both arrive as `testThresholdSec`, coach-baseline.ts) — and the band's
  // paces only without one. The coach's manual zones sit on top (withPaceUpdate).
  if (typeof input.testThresholdSec === 'number' && input.testThresholdSec > 0) {
    threshold = Math.round(input.testThresholdSec);
    source = 'test';
  } else if (typeof bandThreshold === 'number' && bandThreshold > 0) {
    const bandOffset = band?.paceProfile?.offsetSeconds;
    const own = effectiveOffsetSec(input.athleteOffsetSec, band);
    const shift = typeof bandOffset === 'number' && typeof own === 'number' ? own - bandOffset : 0;
    threshold = bandThreshold + shift;
  }
  if (threshold == null || threshold <= 0) return null;
  return {
    // The number of a pack the staff opened says nothing to a trainee: the card has "רמה N" only for the six levels.
    bandNumber: isOpenedPack(band?.bandNumber) ? null : band?.bandNumber ?? null,
    easy: zonePace(threshold, 'easy'),
    tempo: zonePace(threshold, 'tempo'),
    threshold: zonePace(threshold, 'threshold'),
    interval: zonePace(threshold, 'interval'),
    source,
  };
}

/**
 * The pace tiles with the coach's pace update in force (lib/academy/coach-tools.ts): reps
 * move the interval tile, tempo moves tempo and threshold, easy moves easy — the same
 * kinds the update re-resolved the planned sessions by.
 */
export function withPaceUpdate(
  paces: HomePaces | null,
  adjust: (Partial<Record<'reps' | 'tempo' | 'easy', number>> & { zones?: Partial<Record<string, number>> }) | null | undefined,
): HomePaces | null {
  if (!paces || !adjust) return paces;
  const by = (k: 'reps' | 'tempo' | 'easy') => adjust[k] ?? 0;
  const zones = adjust.zones ?? {};
  const hasZones = Object.values(zones).some((v) => typeof v === 'number' && v > 0);
  if (!by('reps') && !by('tempo') && !by('easy') && !hasZones) return paces;
  const move = (v: number | null | undefined, d: number) => (typeof v === 'number' ? v + d : v);
  // A zone the coach set by hand is that number, whatever the kinds would have moved it to.
  const tile = (zone: 'easy' | 'tempo' | 'threshold' | 'interval', v: number | null | undefined, d: number) => {
    const set = zones[zone];
    return (typeof set === 'number' && set > 0 ? set : move(v, d)) as number;
  };
  return {
    ...paces,
    easy: tile('easy', paces.easy, by('easy')),
    tempo: tile('tempo', paces.tempo, by('tempo')),
    threshold: tile('threshold', paces.threshold, by('tempo')),
    interval: tile('interval', paces.interval, by('reps')),
  };
}
