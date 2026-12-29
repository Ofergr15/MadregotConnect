import { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { extractWorkouts } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr } from '@/lib/utils';
import { isRest } from '@/lib/practice/club-day';
import { fromRow, lateForClient } from './model';
import { secondsOfReader, withTheirs } from './second';

// A one-day session IN the week, so the screens that show a week show it the way they show
// any planned session — the feed's next-session card (its watch pill, its RSVP, its detail
// sheet), the Program page — instead of a card of its own (Ofer, 2026-10-18: "a small tidy
// card, like always"). Display only: never written to a plan. The plan wins a day it already
// has a session on.

/**
 * The week's published one-day sessions as planner workouts, oldest first. Throws when they could not be read: with
 * none, the day of one looks like a rest day. A table that is not there yet has none.
 * `reader`: whose week it is. With `day_session_second` on, a date whose second session is their pack's has that one.
 */
export async function daySessionWorkouts(weekStart: string, reader?: string | null): Promise<ParsedWorkout[]> {
  const db = createServerClient();
  const [{ data, error }, theirs] = await Promise.all([
    db.from('day_sessions').select('*')
      .gte('session_date', weekStart).lte('session_date', addDaysToDateStr(weekStart, 6))
      .not('published_at', 'is', null)
      .order('session_date', { ascending: true }),
    secondsOfReader(db, reader, weekStart, addDaysToDateStr(weekStart, 6)),
  ]);
  if (error && !isMissingTable(error)) throw error;
  if (error || !data) return [];
  return withTheirs((data as Record<string, unknown>[]).map(fromRow), theirs).filter((s) => s.steps.length).map((s) => ({
    dayOfWeek: new Date(`${s.date}T12:00:00`).getDay(),
    name: s.title,
    // A key of its own: a delivery of `day:<date>` is the date's own session, not this one.
    workoutKey: `${'second' in s ? 'day2' : 'day'}:${s.date}`,
    steps: s.steps,
    daySession: { date: s.date, quality: s.quality, startTime: s.startTime, place: s.place, hasNutrition: s.nutrition.length > 0, notes: s.description, late: s.late, startsAt: lateForClient(s)?.startsAt ?? s.startTime, ...('second' in s ? { second: true as const, onWatch: false as const } : {}) },
  }));
}

/**
 * The plan's workouts (its first pace lane, as the week views read it) plus the one-day sessions on days it leaves empty.
 * `club`: the plan is the club's. A rest its coach wrote there leaves the day empty, as in planCoversDay, and the session takes its
 * place. In a runner's own week a rest is that runner's, and stays.
 */
export function mergeDaySessions(parsed: unknown, days: ParsedWorkout[], club = false): { workouts: ParsedWorkout[] } {
  const plan = extractWorkouts(parsed);
  const taken = new Set(plan.filter((w) => !club || !isRest(w)).map((w) => w.dayOfWeek));
  const shown = days.filter((d) => !taken.has(d.dayOfWeek));
  return { workouts: [...plan.filter((w) => taken.has(w.dayOfWeek) || !shown.some((d) => d.dayOfWeek === w.dayOfWeek)), ...shown] };
}
