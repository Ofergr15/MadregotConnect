import type { SupabaseClient } from '@supabase/supabase-js';
import type { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { laneWorkouts, type Lane } from '@/lib/academy/group-lane';
import { featureKnown } from '@/lib/features/server';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { standing } from '@/lib/plan-builder/week-told';
import { canonical } from '@/lib/plan-builder/workout-content';
import { workoutDurationSec } from '@/lib/workout-duration';
import { isOptionalWorkout, normalizeParsedWorkouts } from './normalize-plan';
import { nameOf } from './plan-names';
import { PLAN_STATUSES } from './plan-status';
import { packsOf } from './sent-version';
import { sessionMainItem } from './session-summary';
import { isRestStep } from './step-display';
import { planEstimateOptions } from './step-estimate';
import { extractWorkouts, getWorkoutKm, hasSteps, planDayKey } from './workout-parsing';

/**
 * "היום" (switch `native_today_screen`): did today's workout change after the week was published, when, and what was it
 * before. For GET /api/dashboard/weekly, about the caller's own day only.
 *
 * From `weekly_plan_versions`: every publish and every sent save of a week is a row there with its whole body. A draft or a
 * timed week is never read. A publish from before the week was last taken back does not count: that is a new week.
 *
 * What is told is a list of named fields, never the workout itself: the coach's note (`description`, a step's `notes`), the
 * message of a publish and who changed it do not leave here. A change of a note alone is no change. The practice's hour and
 * place are not in the plan, so a new hour is not told here either.
 */
export interface EarlierSession {
  /** The name the coach approved, or what the steps say ("6 × 800 מ׳"). */
  title: string;
  optional: boolean;
  kmMin: number;
  kmMax: number;
  /** 'coach' = the coach wrote the km; anything else is an estimate, as `kmFrom` in `sessions`. */
  kmFrom: string;
  durationSec: number;
  /** The set it is built on, when it is one: 6 × 800 m = { count: 6, distanceM: 800, durationSec: null }. */
  reps: { count: number; distanceM: number | null; durationSec: number | null } | null;
  /** Seconds per km of that block, in the reader's own pack. */
  pace: { min: number; max: number } | null;
}
export interface TodayChange {
  /** YYYY-MM-DD, Israel. A saved copy of the answer that is read tomorrow is not about tomorrow. */
  date: string;
  /** When the week that changed this day was published. */
  changedAt: string;
  /** The day as it was right before. Empty = there was no workout. */
  before: EarlierSession[];
}

interface Version { state: string; version: number; week_start: string; published_at: string | null; body: ParsedWeeklyPlan | null; source: { kind?: string; takenBackAt?: string } | null;
  /** Not read: the coach's message to the runners is in it. */ publish_opts: null }

/** The same steps without a word the coach wrote in them. */
const wordless = (steps: WorkoutStep[]): WorkoutStep[] => steps.map((s) => ({ ...s, notes: undefined, ...(s.repeatSteps ? { repeatSteps: wordless(s.repeatSteps) } : {}) }));

/** What a runner does in a step: its length, its count and its target. */
const shape = (s: WorkoutStep): unknown => [s.type, s.durationType, s.durationValue ?? null, s.durationMaxValue ?? null, s.repeatCount ?? null, s.targetType,
  s.targetPaceMinPerKm ?? null, s.targetPaceMaxPerKm ?? null, s.targetHrMinPct ?? null, s.targetHrMaxPct ?? null, (s.repeatSteps ?? []).map(shape)];

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

function mainNumbers(steps: WorkoutStep[]): Pick<EarlierSession, 'reps' | 'pace'> {
  const item = sessionMainItem(steps);
  if (!item || item.kind === 'ladder') return { reps: null, pace: null };
  const legs = item.step.repeatSteps ?? [];
  const leg = legs.find((s) => !isRestStep(s)) ?? legs[0] ?? item.step;
  const [a, b] = [leg.targetPaceMinPerKm, leg.targetPaceMaxPerKm];
  const length = (type: string) => (leg.durationType === type && positive(leg.durationValue) ? leg.durationValue : null);
  return {
    // A leg that is a set of its own (3 × (2 × 2 km)) is not "3 ×" anything: the title says it.
    reps: item.step.repeatCount && legs.length && !leg.repeatSteps?.length
      ? { count: item.step.repeatCount, distanceM: length('distance'), durationSec: length('time') } : null,
    pace: positive(a) || positive(b) ? { min: positive(a) ? a : b!, max: positive(b) ? b : a! } : null,
  };
}

/** One day of a week: what may be told of it, and what it is compared by. */
function dayIn(week: ParsedWorkout[], dayOfWeek: number): { told: EarlierSession[]; key: string } {
  const all = week.map((w) => ({ ...w, steps: w.steps ?? [] }));
  const opts = planEstimateOptions(all);
  const mine = all.filter((w) => w.dayOfWeek === dayOfWeek && hasSteps(w));
  const told = mine.map((w): EarlierSession => {
    const km = getWorkoutKm(w, opts), steps = wordless(w.steps);
    return { title: nameOf({ ...w, steps }), optional: isOptionalWorkout(w), kmMin: km.min, kmMax: km.max, kmFrom: km.from, durationSec: workoutDurationSec(w, opts), ...mainNumbers(steps) };
  });
  return { told, key: canonical(mine.map((w, i) => [told[i], w.steps.map(shape)])) };
}

/** A version's week as this reader has it. Null = it does not hold their pack (a web-planner week kept with pack 1's paces alone). */
function weekOf(v: Version, own: boolean, lane: Lane): ParsedWorkout[] | null {
  if (!Array.isArray(v.body?.workouts)) return null;
  if (own) return normalizeParsedWorkouts(v.body).workouts;
  const packs = packsOf({ body: v.body, source: v.source });
  if (!packs && lane !== 1) return null;
  return laneWorkouts(normalizeParsedWorkouts(packs ?? v.body), lane);
}

/** The rule, with no read. `now` = the reader's week as it is shown. Null = no change, or not known. */
export function changeOfDay(versions: Version[], now: ParsedWorkout[], who: { own: boolean; lane: Lane }, week: string, dayOfWeek: number): TodayChange | null {
  const stands = standing(versions);
  // The week that is out has to be the last one published, and the one on the screen: anything else is a week nobody recorded.
  if (!stands || stands.since.at(-1) !== stands.live) return null;
  const key = dayIn(now, dayOfWeek).key;
  for (let i = stands.since.length - 1; i >= 0; i--) {
    const held = weekOf(stands.since[i], who.own, who.lane);
    if (!held) return null;
    const day = dayIn(held, dayOfWeek);
    if (day.key === key) continue;
    const next = stands.since[i + 1];
    return next ? { date: planDayKey(week, dayOfWeek), changedAt: new Date(next.published_at!).toISOString(), before: day.told } : null;
  }
  return null;
}

/**
 * Null = nothing to say: off for this person, no change, or not read. The versions are read only once the switch is known
 * to be on. `switches`: the client the switch is read with (a cached one will do).
 */
export async function todayChangeFor(
  db: SupabaseClient, switches: SupabaseClient, me: string,
  plan: { athlete_id?: string | null; status?: string | null; parsed_workouts?: unknown }, lane: Lane, week: string, today: string,
): Promise<TodayChange | null> {
  try {
    const dayOfWeek = [0, 1, 2, 3, 4, 5, 6].find((d) => planDayKey(week, d) === today);
    // A draft is seen by staff alone, and a week written by hand is one too: neither was published.
    if (dayOfWeek === undefined || !(PLAN_STATUSES as readonly string[]).includes(plan.status ?? '')) return null;
    if (!(await featureKnown('native_today_screen', me, switches))) return null;
    const own = !!plan.athlete_id;
    if (own && plan.athlete_id !== me) return null;
    const q = db.from('weekly_plan_versions').select('state, version, week_start, published_at, body, source')
      .eq('week_start', week).in('state', ['published', 'superseded', 'unpublished']);
    const { data, error } = await (own ? q.eq('athlete_id', me) : q.is('athlete_id', null)).order('version', { ascending: false }).limit(60);
    if (error) throw error;
    const shown = normalizeParsedWorkouts(plan.parsed_workouts);
    return changeOfDay(((data ?? []) as Omit<Version, 'publish_opts'>[]).map((v) => ({ ...v, publish_opts: null })), own ? extractWorkouts(shown) : laneWorkouts(shown, lane), { own, lane }, week, dayOfWeek);
  } catch (e) {
    noteSwallowed('plans.todayChange', e);
    return null;
  }
}
