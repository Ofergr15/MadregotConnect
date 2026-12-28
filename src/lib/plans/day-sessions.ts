import type { ParsedWorkout } from '@/lib/ai/types';
import { SECOND_WORKOUT_CLUB_FROM } from './second-workout-club-from';
import { SECOND_WORKOUT_FROM, SECOND_WORKOUT_SHOWN_FROM } from './second-workout-from';

/**
 * Two workouts on one day, or one practice saved in parts? The plan holds one list, and says which only by
 * `partKind`: morning / evening / `single` are workouts of their own; a warm-up, a test and a cool-down belong to the
 * practice they stand beside. Two `main`s are two workouts in a trainee's own week, where coaches add them.
 */

/** Is every workout of this day told apart? Days before the start day, and every day while it is not set, are not. */
export const tellsWorkoutsApart = (date: string): boolean => !!SECOND_WORKOUT_FROM && date.slice(0, 10) >= SECOND_WORKOUT_FROM;
/** Are they listed, counted or not? For what a screen lists only: a text, a title and what is saved ask tellsWorkoutsApart. */
export const showsWorkoutsApart = (date: string): boolean => tellsWorkoutsApart(date) || (!!SECOND_WORKOUT_SHOWN_FROM && date.slice(0, 10) >= SECOND_WORKOUT_SHOWN_FROM);

/** The same for the club's week. */
export const tellsClubWorkoutsApart = (date: string): boolean => tellsWorkoutsApart(date) && !!SECOND_WORKOUT_CLUB_FROM && date.slice(0, 10) >= SECOND_WORKOUT_CLUB_FROM;

type Part = Pick<ParsedWorkout, 'partKind'>;
const ON_ITS_OWN = new Set<ParsedWorkout['partKind']>(['morning', 'evening', 'single']);
const PIECE = new Set<ParsedWorkout['partKind']>(['warmup', 'test', 'cooldown']);

/** One day's workouts (a trainee's own week, normalized), as workouts: each a list of its parts, in the plan's order. */
export function daySessions<T extends Part>(day: T[]): T[][] {
  if (day.length < 2) return day.length ? [day] : [];
  const rest = day.filter((w) => !ON_ITS_OWN.has(w.partKind));
  // A practice cut in parts is one, whatever the parts are called; mains alone are a workout each.
  const cut = rest.some((w) => PIECE.has(w.partKind));
  const whole = rest.some((w) => !PIECE.has(w.partKind)) || rest.length === day.length;
  const out: T[][] = [];
  let practice: T[] | null = null;
  let waiting: T[] = [];
  for (const w of day) {
    if (ON_ITS_OWN.has(w.partKind) || !cut) {
      out.push([...waiting, w]);
      waiting = [];
    } else if (whole) {
      if (practice) practice.push(w);
      else { practice = [w]; out.push(practice); }
    } else if (out.length) out[out.length - 1].push(w);
    else waiting.push(w);
  }
  return out;
}

/** The same day in the club's week: apart only where the plan says morning or evening. Two `main`s there may be one practice. */
export function clubDaySessions<T extends Part>(day: T[]): T[][] {
  if (day.some((w) => w.partKind === 'morning' || w.partKind === 'evening')) return daySessions(day);
  return day.length ? [day] : [];
}
