export interface ParsedWeeklyPlan {
  workouts: ParsedWorkout[];
  /** Days (0–6) the coach wrote only "מנוחה" for: read, with nothing to run. Said by the typed plan's reader alone. */
  restDays?: number[];
  /** The club's week only (lib/plan-builder/pack-weeks.ts): packs that have a week of their own, instead of `workouts`. {} = none has; not there = not said. */
  packWeeks?: PackWeeks;
  /** `entry_same_result`: hard workouts with no warm-up or cool-down in what was read. There = it was looked for, also when empty. Never saved. */
  notWritten?: NotWritten[];
  /** `entry_same_result`: rests of the reading that the coach did not write, or that nobody knows if they did. There = it was looked for, also when empty. Never saved. */
  restsNotWritten?: RestNotWritten[];
}

/** `stepPath`: indices from `workout.steps` down through `repeatSteps`, as in AutoFix. A rest that is written is not in the list. */
export interface RestNotWritten { dayOfWeek: number; partIndex: number; stepPath: number[]; written: 'no' | 'unknown' }

export interface NotWritten { dayOfWeek: number; partIndex: number; parts: Array<'warmup' | 'cooldown'> }

export interface ParsedWorkout {
  dayOfWeek: number; // 0=Sunday, 6=Saturday
  name: string;
  /**
   * The name the staff approved for this session when the plan came in ("10 × 1600",
   * "ארוכה 30 · 14 + 7 + 7") — what a matched run is titled, whatever the laps spelled.
   * Absent = not reviewed; the suggestion is built from the steps (plan-names.ts).
   */
  workoutName?: string;
  description?: string;
  /** Stable across all three group variants; used by activity matching and clipboard paths. */
  workoutKey?: string;
  /**
   * Set on every session of a one-athlete custom week (lib/plans/push-selection.ts
   * remapForAthlete): the key it had in the club's week. normalizeWorkoutParts keeps
   * it, because the key is rebuilt from the day and the parts on that day — so a
   * session moved Wed→Mon became Monday's key, and Monday's own session, now
   * sharing its day, was renumbered too. Both were then recorded, matched and
   * paced as a session they are not.
   */
  originalKey?: string;
  /** 1-based position when a day contains separately recorded workout parts. */
  partIndex?: number;
  /**
   * Where it stands in its day, when that is not the order of the part numbers: a new workout before one that keeps its number. For
   * showing only, never part of a key, and only for this day and number (lib/plans/day-order.ts). Absent = by `partIndex`.
   */
  dayPlace?: { day: number; part: number; place: number };
  partCount?: number;
  /**
   * What kind of part this is. `morning`/`evening` are the two-a-day case the
   * program writes as separate בוקר / ערב blocks — they used to have no value to
   * land on, so the parser folded both sessions into one `single` workout and
   * silently dropped the second one's steps.
   */
  partKind?: 'single' | 'warmup' | 'test' | 'main' | 'cooldown' | 'morning' | 'evening';
  /**
   * The session is offered, not prescribed ("ערב - אופציה"). Kept as its own
   * part rather than flattened into a note or dropped, and labelled as optional
   * wherever the day is rendered.
   */
  optional?: boolean;
  /** The coach's mark, "אימון חשוב": the question after it, and the staff's summary. Only true counts (lib/plans/marked-workout.ts). */
  important?: boolean;
  /** Matcher hints derived by the parser and normalized server-side. */
  expectedDistanceM?: number;
  expectedDurationSec?: number;
  distanceToleranceM?: number;
  activityNameTokens?: string[];
  /** Published artifacts. The structured workout remains the source of truth. */
  clipboardImageUrl?: string;
  clipboardText?: string;
  distanceMinKm?: number;
  distanceMaxKm?: number;
  /**
   * What the import repaired by itself, with the values it replaced.
   *
   * An empty array is not the same as absent: absent means the session has never
   * been through the fixer, empty means it has and there is nothing outstanding —
   * either because nothing was wrong or because the coach undid it. See
   * `lib/plans/auto-fix.ts`, which is also what keeps normalization (it runs on
   * read too) from re-applying a fix that was taken back.
   */
  autoFixes?: AutoFix[];
  /**
   * A coach's pace update already applied to this session's paces, sec/km per kind
   * (`lib/academy/coach-tools.ts`). Kept on the workout so re-applying an update shifts by
   * the difference and never twice. Absent = the paces are exactly as resolved from the test.
   */
  paceAdjust?: Partial<Record<'reps' | 'tempo' | 'easy', number>>;
  /** The trainee's threshold these paces were worked out from, and a mark of the paces it is about (lib/academy/paced-for.ts). Absent = not known. */
  pacedFor?: { thresholdSec?: number; of?: string; moved?: Array<[number | null, number | null, number]> };
  /**
   * Set only on a one-day session merged into the week for display (lib/day-session/week-merge.ts):
   * the coach typed it for one date with no weekly plan. Never stored on a plan.
   */
  daySession?: DaySessionMark;
  /** The day was not read: it was put on `dayOfWeek` for the coach to choose (lib/plans/bad-day.ts). Not kept once the week is saved. */
  dayUnsure?: true;
  steps: WorkoutStep[];
}

/** What the next-session card needs to know about a one-day session. */
export interface DaySessionMark {
  date: string;
  /** A quality session asks who is coming. */
  quality: boolean;
  startTime: string | null;
  place: string | null;
  hasNutrition: boolean;
  /** "הערות לאימון" — shown in the session sheet, never as its title. */
  notes: string | null;
  /** b23 "coach is late" (migration 213); absent/null = none. */
  late?: { minutes: number; note: string | null; at: string } | null;
  /**
   * R22 G7 (feedback 198): the start the club is told, HH:MM: `startTime` plus a "coach is late"
   * notice's minutes, else `startTime`. The late push says "starts 05:30 instead of 05:00"; the
   * RSVP cards drew `startTime` and kept saying 05:00. Absent on marks from before this field.
   */
  startsAt?: string | null;
  /** The date's second session, this reader's pack's (`day_session_second`); absent = the date's own. */
  second?: true;
  /** With `second`: it is not sent to a watch, whatever the date's delivery says. */
  onWatch?: false;
}

/** A repair the import made to a step, and what the step said before it. */
export interface AutoFix {
  /** A time range collapsed to one figure, restored from the step's own note. */
  code: 'timeRange';
  /** Indices from `workout.steps` down through `repeatSteps` — `order` is not unique. */
  stepPath: number[];
  fromSec: number;
  toSec: { min: number; max: number };
}

export interface GroupPace {
  min: number; // seconds per km
  max: number; // seconds per km
}

export interface GroupHeartRate {
  min: number; // percent of max HR
  max: number; // percent of max HR
}

export interface WorkoutStep {
  order: number;
  type: 'warmup' | 'interval' | 'rest' | 'recovery' | 'cooldown' | 'active';
  durationType: 'distance' | 'time' | 'open';
  durationValue?: number; // meters for distance, seconds for time
  /**
   * The far end of a time step written as a range ("40-50 דק׳"): `durationValue`
   * holds 2400 and this holds 3000. Set by the import's auto-fix (see
   * `lib/plans/auto-fix.ts`) so the athlete's board can print the range the coach
   * wrote instead of the single figure the parse had to choose. Only ever set on
   * `durationType: 'time'`; a Garmin push still uses `durationValue`, since a
   * watch can only be given one number.
   */
  durationMaxValue?: number;
  targetType: 'pace' | 'heart_rate' | 'no_target';
  targetZone?: string; // "easy", "threshold", "interval", "tempo", "sprint", "marathon_pace"
  targetPaceMinPerKm?: number; // seconds per km (faster limit) — Group ❶
  targetPaceMaxPerKm?: number; // seconds per km (slower limit) — Group ❶
  group2Pace?: GroupPace; // Group ❷ pace
  group3Pace?: GroupPace; // Group ❸ pace
  targetHrMinPct?: number; // Group ❶
  targetHrMaxPct?: number; // Group ❶
  group2HeartRate?: GroupHeartRate;
  group3HeartRate?: GroupHeartRate;
  /**
   * All three packs' paces for this step, attached only while a club week is being
   * sent to a watch (lib/plans/watch-paces.ts) so the watch can print every pack's
   * pace, not just the runner's own. Never stored on a plan.
   */
  groupPaces?: [GroupPace, GroupPace, GroupPace];
  /** It ends at the lap button on a watch (lib/plans/lap-waits.ts). Like `groupPaces`, only on the way to a watch and never stored. */
  waits?: true;
  /** What is done until that press, in words: "2 ק״מ, עד לחיצה". On the watch's own steps alone. */
  until?: string;
  notes?: string;
  repeatCount?: number;
  repeatSteps?: WorkoutStep[];
}

/** By pack number. */
export type PackWeeks = Partial<Record<1 | 2 | 3, { workouts: ParsedWorkout[] }>>;

export interface GroupedWeeklyPlans {
  group1: ParsedWeeklyPlan;
  group2: ParsedWeeklyPlan;
  group3: ParsedWeeklyPlan;
}
