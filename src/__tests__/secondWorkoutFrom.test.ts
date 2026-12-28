import { describe, expect, it } from 'vitest';
import { SECOND_WORKOUT_FROM, SECOND_WORKOUT_SET_ON, SECOND_WORKOUT_SHOWN_FROM, SECOND_WORKOUT_SHOWN_SET_ON, startDayProblem } from '@/lib/plans/second-workout-from';
import { SECOND_WORKOUT_CLUB_FROM, SECOND_WORKOUT_CLUB_SET_ON } from '@/lib/plans/second-workout-club-from';
import { israelToday } from '@/lib/utils';

/** A start day in the past would grade days people have already seen again. */
describe('the start day of counting both workouts', () => {
  it('the one in the code may ship', () => {
    expect(startDayProblem(SECOND_WORKOUT_FROM, SECOND_WORKOUT_SET_ON, israelToday())).toBeNull();
  });

  it('and so may the day it is shown from', () => {
    expect(startDayProblem(SECOND_WORKOUT_SHOWN_FROM, SECOND_WORKOUT_SHOWN_SET_ON, israelToday())).toBeNull();
  });

  it('and so may the day the club\'s week counts both from', () => {
    expect(startDayProblem(SECOND_WORKOUT_CLUB_FROM, SECOND_WORKOUT_CLUB_SET_ON, israelToday())).toBeNull();
    // Never before a trainee's own week does: without that day this one does nothing.
    if (SECOND_WORKOUT_CLUB_FROM) expect(SECOND_WORKOUT_FROM && SECOND_WORKOUT_FROM <= SECOND_WORKOUT_CLUB_FROM).toBe(true);
  });

  const TODAY = '2027-01-10';
  it.each<[string, string | null, string | null, boolean]>([
    ['off', null, null, true],
    ['the day after it was set', '2027-01-11', '2027-01-10', true],
    ['still good long after', '2026-12-29', '2026-12-28', true],
    ['the day it was set', '2027-01-10', '2027-01-10', false],
    ['a day before it was set', '2027-01-03', '2027-01-10', false],
    ['no set day', '2027-01-11', null, false],
    ['a set day alone', null, '2027-01-10', false],
    ['set before the rule was written', '2026-12-10', '2026-12-01', false],
    ['set tomorrow', '2027-01-20', '2027-01-11', false],
    ['not a date', '2027-02-30', '2027-01-10', false],
  ])('%s', (_name, from, setOn, ok) => {
    const problem = startDayProblem(from, setOn, TODAY);
    if (ok) expect(problem).toBeNull();
    else expect(problem).toEqual(expect.any(String));
  });
});
