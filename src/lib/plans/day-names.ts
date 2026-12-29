import type { ParsedWorkout } from '@/lib/ai/types';
import { mainWorkoutOf } from '@/lib/academy/trainee-today';
import { clubDaySessions, tellsClubWorkoutsApart } from './day-sessions';

const nameOf = (w: ParsedWorkout) => String(w.workoutName || w.name || '').trim();

/**
 * A day of the CLUB's week with two workouts in one line: the names of both. null = say the day as it was always said: before its
 * start day (SECOND_WORKOUT_CLUB_FROM), with one workout, or when a practice was only saved in parts: two main parts of the club's
 * day are one practice, and only what the plan calls morning or evening is a workout of its own.
 */
export function bothNames(day: ParsedWorkout[], date: string): string | null {
  if (!tellsClubWorkoutsApart(date)) return null;
  const sessions = clubDaySessions(day);
  if (sessions.length < 2) return null;
  const names = [...new Set(sessions.map((parts) => nameOf(mainWorkoutOf(parts) ?? parts[0])).filter(Boolean))];
  return names.length > 1 ? names.join(' + ') : null;
}
