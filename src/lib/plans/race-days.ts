import type { ParsedWorkout } from '@/lib/ai/types';
import { laneWorkouts, type Lane } from '@/lib/academy/group-lane';
import { infoOf, staffDays } from './easy-week';
import { personalDates } from './personal-week';
import { isManualPlan } from './scope-server';
import { extractWorkouts } from './workout-parsing';

/**
 * The race (or other one-off workout) that staff wrote for one runner, for the readers that judge a run or price a week by the day's
 * workout (R80-01). It is a row of its own beside the week, always stored as a draft (personal-week.ts), so a reader of sent weeks alone
 * judged the race by the workout it replaced. Only the days the row names: one that does not name them changes nothing. An easy run or
 * rest of an easy week is not a race.
 */
export interface StaffRace { days: ReadonlySet<number>; workouts: ParsedWorkout[] }
type Row = { athlete_id?: string | null; week_start_date?: unknown; parsed_workouts?: unknown };

export const raceKey = (athleteId: string, week: string) => `${athleteId}|${week}`;

/** By `raceKey`. `rows`: the runners' own rows of any status, newest first. */
export function staffRaces(rows: Row[]): Map<string, StaffRace> {
  const out = new Map<string, StaffRace>();
  for (const row of rows) {
    if (!row.athlete_id || !isManualPlan(row)) continue;
    const week = String(row.week_start_date ?? '').slice(0, 10);
    const key = raceKey(row.athlete_id, week);
    if (out.has(key)) continue;
    const dates = infoOf(row.parsed_workouts) ? staffDays(row.parsed_workouts, week) : personalDates(row, week);
    const named = new Set(dates.map((d) => new Date(`${d}T12:00:00Z`).getUTCDay()));
    // The runner's own days are the same in every copy the row carries.
    const workouts = extractWorkouts(row.parsed_workouts as Parameters<typeof extractWorkouts>[0]).filter((w) => named.has(w.dayOfWeek) && !!w.steps?.length);
    if (workouts.length) out.set(key, { days: new Set(workouts.map((w) => w.dayOfWeek)), workouts });
  }
  return out;
}

/** The race as read by a runner of this pack. */
export const raceIn = (race: StaffRace, lane: Lane): ParsedWorkout[] => laneWorkouts({ workouts: race.workouts }, lane);

/** A week's workouts for a pack, from what is stored (null = no week), with the race in place of what its days had. */
export function laneWeek(stored: unknown, lane: Lane, race?: StaffRace): ParsedWorkout[] {
  const week = stored ? laneWorkouts(stored, lane) : [];
  return race ? [...week.filter((w) => !race.days.has(w.dayOfWeek)), ...raceIn(race, lane)] : week;
}
