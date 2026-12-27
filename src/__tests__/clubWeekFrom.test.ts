import { describe, expect, it } from 'vitest';
import { CLUB_WEEK_RULE_FROM, CLUB_WEEK_RULE_SET_ON, startWeekProblem } from '@/lib/plans/club-week-from';
import { israelToday } from '@/lib/utils';

/** The first week that follows S37: a week that has begun keeps the scores its runners have seen. */
describe('the first week a club workout that was not theirs scores nothing', () => {
  it('what is set now may ship', () => {
    expect(startWeekProblem(CLUB_WEEK_RULE_FROM, CLUB_WEEK_RULE_SET_ON, israelToday())).toBeNull();
  });

  it('off, or a Sunday after the day it was set; also once that Sunday has passed', () => {
    expect(startWeekProblem(null, null, '2026-12-25')).toBeNull();
    expect(startWeekProblem('2026-12-27', '2026-12-25', '2026-12-25')).toBeNull();
    expect(startWeekProblem('2026-12-27', '2026-12-25', '2027-03-01')).toBeNull();
  });

  it('refuses a week that has begun, a day that is no Sunday, and a day not set or not real', () => {
    expect(startWeekProblem('2026-12-20', '2026-12-25', '2026-12-25')).toContain('already begun');
    expect(startWeekProblem('2026-12-27', '2026-12-27', '2026-12-27')).toContain('already begun');
    expect(startWeekProblem('2026-12-28', '2026-12-25', '2026-12-25')).toContain('Sunday');
    expect(startWeekProblem('2026-12-27', null, '2026-12-25')).toContain('write the day');
    expect(startWeekProblem(null, '2026-12-25', '2026-12-25')).toContain('without a start');
    expect(startWeekProblem('2026-12-27', '2026-12-20', '2026-12-25')).toContain('not the day it was set');
    expect(startWeekProblem('2027-01-03', '2026-12-30', '2026-12-25')).toContain('not the day it was set');
    expect(startWeekProblem('27.12.2026', '2026-12-25', '2026-12-25')).toBe('not a date');
  });
});
