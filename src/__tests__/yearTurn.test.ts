import { describe, expect, it } from 'vitest';
import { teamDaysBusier } from '@/lib/club-numbers/compute';

/** What the days around 1 January do to screens that count from the start of the month or the year. */
describe('the turn of the year', () => {
  it('club numbers say nothing about team days until the new year has runs on other days too', () => {
    expect(teamDaysBusier([0, 0, 0, 0, 0, 0, 0], [2, 5])).toBeNull(); // 1.1, before the first run
    expect(teamDaysBusier([0, 0, 0, 0, 0, 14, 0], [2, 5])).toBeNull(); // 1.1.2027 is a Friday, a team day
    expect(teamDaysBusier([4, 4, 4, 4, 4, 4, 4], [])).toBeNull();
    expect(teamDaysBusier([2, 2, 4, 2, 2, 4, 2], [2, 5])).toBe(100);
  });
});
