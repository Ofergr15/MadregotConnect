import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { planWeekStartOf } from '@/lib/utils';
import { pickPlan } from '@/lib/plans/scope';
import { isManualPlan } from '@/lib/plans/scope-server';
import { planEstimateOptions } from '@/lib/plans/step-estimate';
import { plannedLoad, restateOptions, restateSteps, thresholdOn, type TestPoint } from './load';
import type { ShownPacks } from './book-server';
import { workoutWithoutPackPaces } from './pack-pace';
import { DISPLAY_REFERENCE, forNoTest, planPaceBasis } from './plan-basis';
import { extractWorkouts } from './report';
import type { SecondWorkouts } from './same-day';
import { clubDaySessions, tellsClubWorkoutsApart, tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { mainWorkoutOf, todayCard, type TodayCard } from './trainee-today';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withoutAccountMark } from '@/lib/garmin/account-change';
import { markWaits } from '@/lib/plans/lap-waits';
import { WATCH_TEXT, isWhatWasSent } from '@/lib/garmin/watch-text';
import { bodyRev } from '@/lib/plan-builder/draft-version';
import { movedFrom, nowKeyMark } from '@/lib/watch/session-day';

/**
 * A trainee's planned day as the card the home draws (lib/academy/trainee-today.ts
 * `todayCard`), for a few dates at once — shared by GET /api/academy/today and the morning
 * reminder (morning-reminder-server.ts), so the push says exactly what the home shows.
 *
 * WHOSE PLAN: per week the trainee's OWN weekly_plans row, else the club's group plan in
 * their group's variant, never another trainee's (`pickPlan`, lib/plans/scope.ts). `planRows`
 * are what `planRowsFilter(athleteId)` returned for the weeks involved. A race that staff wrote is passed over: its row
 * holds the club's days (R75-01, step 1; the race's own day is not drawn yet).
 */

export { DISPLAY_REFERENCE };

export interface DayCardsInput {
  dates: string[];
  athleteId: string;
  groupId: string | null;
  planRows: Array<{ id?: string | null; week_start_date: string; parsed_workouts: unknown; athlete_id: string | null; created_at?: string }>;
  /** The club's packs by goal (book-server loadShownPacks): whose version of the week, and what its paces were written for. */
  packs: ShownPacks;
  /** Usable tests, oldest first (loadTestsFor). */
  tests: TestPoint[];
  /** Dates whose workout is on the watch. */
  onWatch: Set<string>;
  /** A run is already in on this date. */
  doneOn: (date: string) => boolean;
  /** The days of a week with two workouts, and whose each run is (same-day.ts). Absent: one workout a day, as the reminder says it. */
  second?: (weekStart: string, plan: { id: string | null; own: boolean; workouts: ParsedWorkout[] }) => SecondWorkouts | null;
  /** Whether this very workout is on the watch, asked for a day's other workouts. */
  keyOnWatch?: (date: string, workoutKey: string | undefined) => boolean;
  /** `watchKeys`, for a day of the club's week with two workouts: there the day's first goes by its own send too. */
  keys?: Set<string>;
  /** When it was sent, asked for a workout that `onWatch` / `keyOnWatch` say is there (`watch_sent_date`). Absent: not said. */
  sent?: SentTimes;
}

export function dayCards(input: DayCardsInput): { cards: Record<string, TodayCard>; planWeeks: Record<string, boolean> } {
  const { athleteId, packs, tests } = input;
  const lane = packs.versionOf(input.groupId);
  const newest = tests.length ? tests[tests.length - 1].thresholdSec : null;
  const weekStarts = [...new Set(input.dates.map(d => planWeekStartOf(d)))];

  const planWeeks: Record<string, boolean> = {};
  const byWeek = new Map<string, { workouts: ParsedWorkout[]; referenceSec: number; drawAtSec: number; scale: number; noPace: boolean; second: SecondWorkouts | null; own: boolean }>();
  for (const weekStart of weekStarts) {
    const plan = pickPlan(input.planRows.filter(p => String(p.week_start_date).slice(0, 10) === weekStart && !isManualPlan(p)), athleteId);
    const stored = plan ? extractWorkouts(plan.parsed_workouts as never, lane) : [];
    const workouts = plan && !plan.athlete_id ? forNoTest(plan.parsed_workouts, stored, lane, newest) : stored;
    planWeeks[weekStart] = workouts.length > 0;
    if (!plan) continue;
    // Whose paces the steps are in (lib/academy/plan-basis.ts): the trainee's own row is at
    // their own threshold; the club's week at a squad lane's, restated to the trainee's.
    const basis = planPaceBasis({
      planAthleteId: plan.athlete_id,
      parsedWorkouts: plan.parsed_workouts,
      lane,
      laneRefs: packs.refs,
      thresholdSec: newest,
    });
    // Nobody knows whose paces the club's week is in: the card has the session, and no pace, time or ⚡.
    const noPace = !!basis.packsUnclear;
    byWeek.set(weekStart, {
      workouts: noPace ? workouts.map(workoutWithoutPackPaces) : workouts,
      referenceSec: basis.referenceSec, drawAtSec: basis.drawAtSec, scale: basis.scale, noPace,
      second: input.second?.(weekStart, { id: plan.id ?? null, own: !!plan.athlete_id, workouts }) ?? null, own: !!plan.athlete_id,
    });
  }

  const cards: Record<string, TodayCard> = {};
  for (const date of input.dates) {
    const week = byWeek.get(planWeekStartOf(date));
    if (!week) continue;
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const sessions = week.second?.days.get(date);
    // The week's row of that day: the second workout, when only it was run.
    const workout = (sessions && week.second?.rowOf.get(dow)) || mainWorkoutOf(week.workouts.filter(w => w.dayOfWeek === dow));
    if (!workout) continue;
    const T = thresholdOn(date, tests)?.thresholdSec ?? null;
    // Priced in the trainee's paces, over the same legs (a repeat's last jog is between the
    // reps, as the card's bar draws it), so "כ־51 דק׳" and "⚡ 62" count the same session.
    const opts = restateOptions(planEstimateOptions(week.workouts), week.scale);
    const cardOf = (w: ParsedWorkout, onWatch: boolean, done: boolean) => todayCard(w, {
      date,
      referenceSec: week.referenceSec,
      drawAtSec: week.drawAtSec,
      onWatch,
      expectedLoad: T && !week.noPace ? plannedLoad(restateSteps(w.steps, week.scale), T, opts) : null,
      done,
      // No test: the steps are the plan's shape at a lane's paces, not the trainee's.
      ownPace: newest != null && !week.noPace,
    });
    // Two workouts: each is done by its own run, not by any run of the day.
    const doneBy = (parts: ParsedWorkout[]) => input.doneOn(date) && parts.some(w => !!w.workoutKey && !!week.second?.placed.get(w.workoutKey)?.length);
    const others = (sessions ?? []).filter(parts => !parts.includes(workout));
    const there = !week.own && sessions && input.keys ? besidesOthers(input.keys, date, others.flatMap(parts => parts.map(w => w.workoutKey)), input.sent)
      : { onWatch: input.onWatch.has(date), at: input.sent?.days.get(date) };
    cards[date] = {
      ...sentField(there.onWatch ? there.at : undefined),
      ...cardOf(workout, there.onWatch, sessions && tellsWorkoutsApart(date) ? doneBy(sessions.find(parts => parts.includes(workout)) ?? [workout]) : input.doneOn(date)),
      ...(others.length ? { sameDay: others.map(parts => {
        // The key the week's list opens it by.
        const w = week.second!.others.find(o => o.date === date && parts.includes(o.raw))?.raw ?? mainWorkoutOf(parts) ?? parts[0];
        return { ...cardOf(w, !!input.keyOnWatch?.(date, w.workoutKey), doneBy(parts)), ...sentField(input.keyOnWatch?.(date, w.workoutKey) ? input.sent?.keys.get(`${date}|${w.workoutKey}`) : undefined), workoutKey: w.workoutKey, ...(w.optional ? { optional: true as const } : {}) };
      }) } : {}),
    };
  }
  return { cards, planWeeks };
}

export interface SentRow { workout_date: string; status: string; plan_id?: string | null; workout_key?: string | null; workout_data?: unknown; created_at?: string | null }

/**
 * When what counts as "on the watch" was sent, by our own rows: `days` as `watchDates`, `keys` as `watchKeys`. It is all that we know: nothing
 * asks the runner's Garmin again, so one they took off their calendar still counts. Of two rows, the later.
 */
export interface SentTimes { days: Map<string, string>; keys: Map<string, string> }
/** The columns of `SentRow`; the time only when it is said, so that off reads what it always did. */
const SENT_COLUMNS = 'workout_date, status, plan_id, workout_key, workout_data';
export const sentColumns = (withTime: boolean) => (withTime ? `${SENT_COLUMNS}, created_at` : SENT_COLUMNS) as typeof SENT_COLUMNS;
export const sentField = (at: string | undefined): { sentAt?: string } => (at ? { sentAt: at } : {});
const noteSent = (times: Map<string, string> | undefined, of: string, d: SentRow) => {
  const ms = times ? Date.parse(d.created_at ?? '') : NaN;
  if (Number.isFinite(ms) && !(Date.parse(times!.get(of) ?? '') >= ms)) times!.set(of, new Date(ms).toISOString());
};

interface SentPlan { id?: string | null; week_start_date: string; athlete_id?: string | null; parsed_workouts?: unknown }

/**
 * Whether what was sent is still the workout as it is now, the comparison of `weekAlreadyThere` (coach-tools-server.ts):
 * a day the coach corrected after the send is not on the watch. Asked of the trainee's OWN week, from `today` on.
 * As before, by the delivery alone: a day that has passed (it is not sent again), the club's week (each pack's copy is
 * built by its sender: `watchDates` is told of its workouts, `older`), and a row that is not in Garmin's form (an Apple Watch's, or one that kept no workout).
 * `key` not given: the main workout of the day, which is the one the day's card shows.
 * `planned`: the date the plan has it on, when it stands on another one (`plannedDate`).
 */
export function stillAsSent(plan: SentPlan, d: SentRow, today: string, key?: string, planned?: string): boolean {
  const date = String(d.workout_date).slice(0, 10);
  if (!plan.athlete_id || date < today || !Array.isArray((d.workout_data as { workoutSegments?: unknown } | null | undefined)?.workoutSegments)) return true;
  try {
    const dow = dayOf(planned ?? date);
    const day = normalizeParsedWorkouts({ workouts: extractWorkouts(plan.parsed_workouts as never) }).workouts.filter(w => w.dayOfWeek === dow);
    const w = key === undefined ? mainWorkoutOf(day) ?? day[0] : day.find(x => x.workoutKey === key);
    if (!w?.steps?.length) return false;
    const same = (now: unknown, was: unknown) => bodyRev(now) === bodyRev(withoutAccountMark(was));
    // The pace alarms are the trainee's own switch: on or off since, it is the same workout. A pack's profile holds no zone
    // paces (lib/garmin/types.ts PaceProfile), so it changes nothing here.
    // Before 24.12 a heart rate was not put in the step's words, and such a row has no mark: it is also set beside the
    // workout without it. A row like that, with only its heart rate changed since, reads as sent.
    const old = (s: WorkoutStep): WorkoutStep => ({ ...s, ...(s.targetType === 'heart_rate' ? { targetType: 'no_target' as const } : {}), ...(s.repeatSteps ? { repeatSteps: s.repeatSteps.map(old) } : {}) });
    const forms = WATCH_TEXT in (d.workout_data as object) ? [w] : [w, { ...w, steps: w.steps.map(old) }];
    // Club days in a trainee's week were sent with the lap button's waits (lib/plans/lap-waits).
    return [...forms, ...markWaits(forms)].some(x => [true, false].some(paceTarget => isWhatWasSent(text => convertToGarminWorkout(x, {}, { paceTarget, text, note: true }), d.workout_data, same)));
  } catch { return false; } // cannot be built: it would not be sent like this
}

const dayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/**
 * The date in the plan of a workout that was sent. A coach may move one to another day for one runner: the plan stays as
 * it is, and the workout is on the watch, on that other day. Then it is the workout of its own day, not of the day it
 * stands on. Where the plan itself was changed the watch still has it on the old day, so the row answers for that day only.
 */
function plannedDate(plan: SentPlan, d: SentRow): string {
  const at = String(d.workout_date).slice(0, 10);
  const home = movedFrom({ plan_id: d.plan_id, workout_key: d.workout_key, workout_date: at });
  if (!home) return at;
  try {
    const { workouts } = normalizeParsedWorkouts({ workouts: extractWorkouts(plan.parsed_workouts as never) });
    return workouts.some(w => w.workoutKey === d.workout_key && w.dayOfWeek === dayOf(home)) ? home : at;
  } catch { return at; }
}

/**
 * `<date>|<workout key>` of the trainee's workouts that are on the watch as they are now: for a day's other workouts.
 * Their OWN weeks are asked, and the club's only where it is their week and tells the day's workouts apart (`tellsClubWorkoutsApart`,
 * no day while its start date is not set): it has the same keys, so what was left of a club send would answer for a workout of
 * theirs. A club workout goes by `older`, as in `watchDates`, and what was sent counts for the workout that it is now (`nowKey`).
 */
export function watchKeys(input: { athleteId: string; planRows: SentPlan[]; deliveries: SentRow[]; today: string; older?: Set<string>; sent?: SentTimes }): Set<string> {
  const plans = new Map(input.planRows.filter(p => p.athlete_id === input.athleteId).map(p => [String(p.id), p]));
  const weekOf = (p: SentPlan) => String(p.week_start_date).slice(0, 10);
  const clubs = input.planRows.filter(p => !p.athlete_id && !isManualPlan(p)
    && pickPlan(input.planRows.filter(q => weekOf(q) === weekOf(p) && !isManualPlan(q)), input.athleteId) === p);
  const clubKey = (d: SentRow): string[] => {
    const at = String(d.workout_date).slice(0, 10);
    const plan = clubs.find(p => (d.plan_id ? String(p.id) === String(d.plan_id) : d.workout_key === `day:${at}` && weekOf(p) === planWeekStartOf(at)));
    if (!plan) return [];
    const date = d.plan_id ? plannedDate(plan, d) : at;
    if (!tellsClubWorkoutsApart(date) || input.older?.has(`${date}|${d.workout_key}`)) return [];
    const key = `${date}|${nowKey(input.older, date, d.workout_key)}`;
    noteSent(input.sent?.keys, key, d);
    return [key];
  };
  return new Set(input.deliveries.flatMap((d) => {
    const plan = d.status === 'success' && d.plan_id ? plans.get(String(d.plan_id)) : undefined;
    if (!plan) return d.status === 'success' ? clubKey(d) : [];
    const date = plannedDate(plan, d);
    if (!stillAsSent(plan, d, input.today, d.workout_key ?? undefined, date)) return [];
    noteSent(input.sent?.keys, `${date}|${d.workout_key}`, d);
    return [`${date}|${d.workout_key}`];
  }));
}

/** The key that what was sent has in the week now, as far as it is known. */
const nowKey = (older: Set<string> | undefined, date: string, sentAs: string | null | undefined) => {
  const start = nowKeyMark(date, sentAs, '');
  return [...(older ?? [])].find(x => x.startsWith(start))?.slice(start.length) ?? sentAs;
};

/**
 * Whether the day's row of a club day with two workouts is on the watch: something of the day is, and it is none of the `others`. What is
 * not known to be one of them (a one-day session, a key the week no longer has) speaks for the row, as it does for a day with one.
 */
function besidesOthers(keys: Set<string>, date: string, others: Array<string | null | undefined>, sent?: SentTimes): { onWatch: boolean; at: string | undefined } {
  const not = new Set(others.map(k => `${date}|${k}`));
  const mine = [...keys].filter(k => k.startsWith(`${date}|`) && !not.has(k));
  return { onWatch: mine.length > 0, at: mine.flatMap(k => sent?.keys.get(k) ?? []).sort().at(-1) };
}

/** The same for a row that is known by its key (the coach's week board). null: not a club day with two workouts, so `watchDates` speaks for it. */
export function clubRowOnWatch(q: { athleteId: string; planRows: SentPlan[]; date: string; rowKey: string | null | undefined; keys: Set<string>; sent?: SentTimes }): { onWatch: boolean; at: string | undefined } | null {
  if (!q.rowKey || !tellsClubWorkoutsApart(q.date)) return null;
  const plan = pickPlan(q.planRows.filter(p => String(p.week_start_date).slice(0, 10) === planWeekStartOf(q.date) && !isManualPlan(p)), q.athleteId);
  if (!plan || plan.athlete_id) return null;
  // Whichever pack's version the row is of: the one that has it.
  const day = [1, 2, 3].map(n => extractWorkouts(plan.parsed_workouts as never, n).filter(w => w.dayOfWeek === dayOf(q.date))).find(list => list.some(w => w.workoutKey === q.rowKey));
  const sessions = clubDaySessions(day ?? []);
  if (sessions.length < 2) return null;
  return besidesOthers(q.keys, q.date, sessions.filter(parts => !parts.some(w => w.workoutKey === q.rowKey)).flat().map(w => w.workoutKey), q.sent);
}

/**
 * The dates whose SHOWN workout is on the watch (2026-10-19). A delivery counts only
 * when it is of the plan row the day card is drawn from — the trainee's own week when
 * they have one, else the club's — so a club session or a day session that reached the
 * watch no longer reads as "on the watch" above a personal workout that did not.
 * A day session (no plan_id, `workout_key` `day:<date>`) counts only under the club
 * week, where it is the club's session of that day. And it counts only while the workout
 * is still the one that was sent (`stillAsSent`). One that was moved for this runner counts for its day in the plan
 * (`plannedDate`), so `deliveries` are those of the whole week.
 */
export function watchDates(input: {
  dates: string[];
  athleteId: string;
  planRows: Array<{ id?: string | null; week_start_date: string; athlete_id?: string | null; status?: string | null; parsed_workouts?: unknown }>;
  deliveries: SentRow[];
  weekStartOf: (date: string) => string;
  today: string;
  /** What of the club's week went out in an earlier version (lib/watch/older-version.ts clubOlderSent). Absent: not asked. */
  older?: Set<string>;
  /** Filled with when each was sent. */
  sent?: SentTimes;
}): Set<string> {
  const out = new Set<string>();
  for (const date of input.dates) {
    const weekStart = input.weekStartOf(date);
    const plan = pickPlan(input.planRows.filter(p => String(p.week_start_date).slice(0, 10) === weekStart && !isManualPlan(p)), input.athleteId);
    const personal = !!plan?.athlete_id;
    const fits = (d: SentRow) => {
      if (d.status !== 'success') return false;
      if (d.plan_id) return !!plan?.id && String(d.plan_id) === String(plan.id) && plannedDate(plan, d) === date && stillAsSent(plan, d, input.today, undefined, date)
        && !(!personal && (input.older?.has(date) || input.older?.has(`${date}|${d.workout_key}`)));
      return String(d.workout_date).slice(0, 10) === date && !personal && !!d.workout_key?.startsWith('day:');
    };
    const hits = input.sent ? input.deliveries.filter(fits) : input.deliveries.some(fits) ? [null] : [];
    if (hits.length) out.add(date);
    for (const d of hits) if (d) noteSent(input.sent?.days, date, d);
  }
  return out;
}
