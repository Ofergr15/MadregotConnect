import type { SupabaseClient } from '@supabase/supabase-js';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { isOptionalWorkout } from '@/lib/plans/normalize-plan';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { hasSteps } from '@/lib/plans/workout-parsing';
import { daysByMark } from '@/lib/quality-session/marked-days';
import { loadPlanDays, loadSpecialDays, planWorkoutLists } from '@/lib/quality-session/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { planWeekStartOf } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * Does the club practise on this date? The team weekdays (reminder_config.teamDays) only say
 * when a practice usually is; one that was cancelled or moved is still announced and still
 * counted if nobody looks further. This is the look further, for the two "practice tomorrow"
 * pushes, the question to the approver, and the "perfect month" badge.
 *
 * In this order:
 *   1. a required workout that day in the club's published week is a practice, whatever a one-day
 *      session says: the screens show the plan's workout on such a day and leave the one-day
 *      session out (lib/day-session/week-merge);
 *   2. otherwise the date's published one-day session decides, by its quality mark;
 *   3. otherwise a date marked a special day is a practice, and so is a picked day with something
 *      planned in it;
 *   4. otherwise a published week with workouts, and none required that day, says "no practice".
 * No published week, a week that holds no workouts at all, or a failed read: not known, which
 * every caller treats as it did before (the push goes, the date counts).
 */

export interface PracticeFacts {
  /** The date's PUBLISHED one-day session: its quality mark. null = none (or the mark is not known). */
  daySessionQuality: boolean | null;
  /** The club's published plan of the date's week, as stored. null = no published week. */
  plan: unknown;
  /** The super user marked the date a quality day whatever the plan says. */
  special?: boolean;
  /** The day was picked as a quality day on the plan screen: an optional workout counts too. */
  picked?: boolean;
}

/** A rest row is kept in the week with no steps; a row with a workout's name and no steps is a workout. */
const REST_NAME = /^\s*(יום\s+)?(מנוחה|rest)(?![א-תa-z])/i;
export const isRest = (w: ParsedWorkout) => !hasSteps(w) && (!(w.name || '').trim() || REST_NAME.test(w.name || ''));

/** Is it written that there is no practice on `date`. Pure. */
export function saysNoPractice(date: string, f: PracticeFacts): boolean {
  // Any pack's list: a practice of one pack is a practice.
  const workouts = planWorkoutLists(f.plan).flat();
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const planned = workouts.filter((w) => w.dayOfWeek === dow && !isRest(w));
  if (planned.some((w) => !isOptionalWorkout(w))) return false;
  if (f.daySessionQuality !== null) return !f.daySessionQuality;
  if (f.special || (f.picked && planned.length > 0)) return false;
  return workouts.length > 0;
}

/** Those of `dates` on which the club does not practise. null = could not be read. Never throws. */
export async function noPracticeDates(db: SupabaseClient, dates: string[]): Promise<Set<string> | null> {
  if (dates.length === 0) return new Set();
  try {
    const weeks = [...new Set(dates.map((d) => planWeekStartOf(d)))];
    const [plans, days, special, picked] = await Promise.all([
      db.from('weekly_plans').select('week_start_date, parsed_workouts')
        .eq('coach_id', COACH_ID).is('athlete_id', null)
        .in('week_start_date', weeks).in('status', [...PLAN_STATUSES]) // a draft is not the plan
        .order('created_at', { ascending: false }),
      db.from('day_sessions').select('session_date, quality').in('session_date', dates).not('published_at', 'is', null),
      loadSpecialDays(db as never),
      loadPlanDays(db as never),
    ]);
    if (plans.error) throw plans.error;
    // No such table (or mark) in this database: there are no one-day sessions to ask.
    if (days.error && !isSchemaMissing(days.error)) throw days.error;
    const planOf = new Map<string, unknown>();
    for (const p of (plans.data || []) as Array<{ week_start_date: string; parsed_workouts: unknown }>) {
      if (!planOf.has(p.week_start_date)) planOf.set(p.week_start_date, p.parsed_workouts); // the newest
    }
    const markOf = new Map<string, boolean | null>();
    for (const s of ((days.error ? [] : days.data) || []) as Array<{ session_date: string; quality?: boolean | null }>) {
      markOf.set(s.session_date, typeof s.quality === 'boolean' ? s.quality : null);
    }
    const marks = new Map(await Promise.all([...planOf].map(async ([week, plan]) => [week, await daysByMark(db as never, planWorkoutLists(plan))] as const)));
    return new Set(dates.filter((date) => {
      const week = planWeekStartOf(date);
      return saysNoPractice(date, {
        daySessionQuality: markOf.get(date) ?? null,
        plan: planOf.get(week) ?? null,
        special: special.includes(date),
        picked: !!(marks.get(week) ?? picked[week])?.includes(new Date(`${date}T12:00:00Z`).getUTCDay()),
      });
    }));
  } catch (err) {
    console.error('[practice] not known whether the club practises:', errorCode(err));
    return null;
  }
}

/** One date, for a push that is about to go: true only when it is known that there is no practice. */
export async function isNoPractice(db: SupabaseClient, date: string): Promise<boolean> {
  return (await noPracticeDates(db, [date]))?.has(date) ?? false;
}
