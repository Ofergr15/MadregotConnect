import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeWeekStreak } from '@/lib/utils';

// Vercel's clock is UTC. Between 00:00 and 03:00 Israel on a Monday the raw instant is
// still Sunday in UTC; with no run yet in the new week the streak used to step back from
// that raw instant, land in the week BEFORE last, and drop last week from the count.
describe('computeWeekStreak on a UTC server, Monday night in Israel', () => {
  const tz = process.env.TZ;
  beforeAll(() => { process.env.TZ = 'UTC'; });
  afterAll(() => { process.env.TZ = tz; });

  const keys = new Set(['2026-11-23', '2026-11-16']); // last week and the one before

  it('Monday 01:30 Israel (Sunday 23:30 UTC) still counts last week', () => {
    expect(computeWeekStreak(keys, new Date('2026-11-29T23:30:00Z'))).toBe(2);
  });

  it('Monday 00:30 Israel in summer time (Sunday 21:30 UTC)', () => {
    expect(computeWeekStreak(new Set(['2026-08-17', '2026-08-10']), new Date('2026-08-23T21:30:00Z'))).toBe(2);
  });

  it('agrees with later the same Monday', () => {
    expect(computeWeekStreak(keys, new Date('2026-11-30T09:00:00Z'))).toBe(2);
  });

  it('only last week run: 1, not 0', () => {
    expect(computeWeekStreak(new Set(['2026-11-23']), new Date('2026-11-29T23:30:00Z'))).toBe(1);
  });
});
