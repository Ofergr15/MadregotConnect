import type { ParsedWorkout } from '@/lib/ai/types';
import { mainWorkoutOf } from '@/lib/academy/trainee-today';
import { daySessions, tellsWorkoutsApart } from './day-sessions';

const nameOf = (w: ParsedWorkout) => String(w.workoutName || w.name || '').trim();

/**
 * A day with two workouts in one line: the names of both. null = say the day as it was always said: before the start
 * day (SECOND_WORKOUT_FROM: a day that is only shown is said as before), with one workout, or when a practice was only saved in parts.
 */
export function bothNames(day: ParsedWorkout[], date: string): string | null {
  if (!tellsWorkoutsApart(date)) return null;
  const sessions = daySessions(day);
  if (sessions.length < 2) return null;
  const names = [...new Set(sessions.map((parts) => nameOf(mainWorkoutOf(parts) ?? parts[0])).filter(Boolean))];
  return names.length > 1 ? names.join(' + ') : null;
}
