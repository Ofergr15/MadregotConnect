import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activityWeekStart, addDaysToDateStr, computeWeekStreak } from '@/lib/utils';

// The streak as its callers build it: start_time strings (the athlete's wall clock in a
// UTC-shaped timestamp) → Monday keys → computeWeekStreak. Run on both clocks it is
// evaluated on, the server's and an Israeli browser's.
const weeksOf = (...startTimes: string[]) => new Set(startTimes.map((s) => activityWeekStart(s)));

/** `count` consecutive Monday keys, newest first. */
const mondaysBack = (newest: string, count: number) =>
  Array.from({ length: count }, (_, i) => addDaysToDateStr(newest, -7 * i));

describe.each(['UTC', 'Asia/Jerusalem'])('activity-week streak, TZ=%s', (zone) => {
  const tz = process.env.TZ;
  beforeAll(() => { process.env.TZ = zone; });
  afterAll(() => {
    // Assigning undefined would store the string "undefined".
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  const wednesday = new Date('2026-08-26T09:00:00Z'); // week of Mon 2026-08-24

  it('runs on the clock it claims to', () => {
    expect(new Date('2026-08-26T09:00:00Z').getHours()).toBe(zone === 'UTC' ? 9 : 12);
  });

  describe('Monday anchor', () => {
    it('a late Sunday run and an early Monday run are two weeks', () => {
      const weeks = weeksOf('2026-08-23T23:50:00+00:00', '2026-08-24T00:10:00+00:00');
      expect([...weeks]).toEqual(['2026-08-17', '2026-08-24']);
      expect(computeWeekStreak(weeks, wednesday)).toBe(2);
    });

    it('a Monday run and the Sunday that closes its week are one week', () => {
      const weeks = weeksOf('2026-08-24T06:00:00+00:00', '2026-08-30T22:30:00+00:00');
      expect([...weeks]).toEqual(['2026-08-24']);
      expect(computeWeekStreak(weeks, new Date('2026-08-30T20:00:00Z'))).toBe(1);
    });

    it('Sunday is still the old week; the new one opens on Monday', () => {
      // Last ran in the week of 08-17. All through Sunday 08-30 that is "last week";
      // from Monday 08-31 it is two weeks back and the streak is over.
      const weeks = new Set(['2026-08-17', '2026-08-10']);
      expect(computeWeekStreak(weeks, new Date('2026-08-30T20:59:00Z'))).toBe(2); // Sun 23:59 Israel
      expect(computeWeekStreak(weeks, new Date('2026-08-30T21:00:00Z'))).toBe(0); // Mon 00:00 Israel
    });

    it('Sunday-keyed plan weeks never match', () => {
      expect(computeWeekStreak(new Set(['2026-08-23', '2026-08-16']), wednesday)).toBe(0);
    });
  });

  describe('gap week', () => {
    it('a gap ends the count however long the history behind it', () => {
      const weeks = new Set(['2026-08-24', '2026-08-17', ...mondaysBack('2026-08-03', 20)]);
      expect(computeWeekStreak(weeks, wednesday)).toBe(2);
    });

    it('one run anywhere in the missing week joins both sides', () => {
      const weeks = weeksOf(
        '2026-08-25T06:00:00+00:00', '2026-08-18T06:00:00+00:00',
        '2026-08-04T06:00:00+00:00', '2026-07-28T06:00:00+00:00',
      );
      expect(computeWeekStreak(weeks, wednesday)).toBe(2);
      weeks.add(activityWeekStart('2026-08-16T21:00:00+00:00')); // the gap's last evening
      expect(computeWeekStreak(weeks, wednesday)).toBe(5);
    });

    it('only the current week is forgiven: no run this week or last is 0', () => {
      expect(computeWeekStreak(new Set(mondaysBack('2026-08-10', 10)), wednesday)).toBe(0);
    });

    it('with no run yet this week, a gap before last week still stops it', () => {
      expect(computeWeekStreak(new Set(['2026-08-17', '2026-08-03']), wednesday)).toBe(1);
    });

    it('the first run after a missed week starts again at 1', () => {
      expect(computeWeekStreak(new Set(['2026-08-24', ...mondaysBack('2026-08-10', 5)]), wednesday)).toBe(1);
    });
  });

  describe('calendar edges', () => {
    it.each([
      ['clocks back, 2026-10-25', '2026-11-02', '2026-11-04T09:00:00Z'],
      ['clocks forward, 2026-03-27', '2026-04-06', '2026-04-08T09:00:00Z'],
      ['new year', '2027-01-11', '2027-01-13T09:00:00Z'],
    ])('%s: no week skipped, and a gap there is still a gap', (_name, newest, now) => {
      const weeks = mondaysBack(newest, 6);
      expect(computeWeekStreak(new Set(weeks), new Date(now))).toBe(6);
      expect(computeWeekStreak(new Set(weeks.filter((_, i) => i !== 2)), new Date(now))).toBe(2);
    });

    it('counts every week of a two-year history', () => {
      expect(computeWeekStreak(new Set(mondaysBack('2026-08-24', 104)), wednesday)).toBe(104);
    });
  });
});
