// lib/plans/cache — the Data Cache tag on every weekly_plans read, and the purge
// every writer calls after a successful write. next/cache is mocked at the boundary.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const revalidateTag = vi.fn();
vi.mock('next/cache', () => ({ revalidateTag: (...a: unknown[]) => revalidateTag(...a) }));

const { WEEKLY_PLANS_TAG, revalidateWeeklyPlans } = await import('@/lib/plans/cache');

beforeEach(() => {
  revalidateTag.mockReset();
});

describe('WEEKLY_PLANS_TAG', () => {
  it('is the tag the plan-reading routes are cached under', () => {
    expect(WEEKLY_PLANS_TAG).toBe('weekly-plans');
  });
});

describe('revalidateWeeklyPlans', () => {
  it('purges the weekly-plans tag with expire 0 (no stale copy served)', () => {
    revalidateWeeklyPlans();
    expect(revalidateTag).toHaveBeenCalledTimes(1);
    expect(revalidateTag).toHaveBeenCalledWith(WEEKLY_PLANS_TAG, { expire: 0 });
  });

  it('never uses a named cacheLife profile (which would allow stale-while-revalidate)', () => {
    revalidateWeeklyPlans();
    const [, profile] = revalidateTag.mock.calls[0];
    expect(typeof profile).toBe('object');
    expect(profile).toEqual({ expire: 0 });
  });

  it('returns nothing', () => {
    revalidateTag.mockReturnValue('ignored');
    expect(revalidateWeeklyPlans()).toBeUndefined();
  });

  it('purges once per call, every call', () => {
    revalidateWeeklyPlans();
    revalidateWeeklyPlans();
    revalidateWeeklyPlans();
    expect(revalidateTag).toHaveBeenCalledTimes(3);
    for (const call of revalidateTag.mock.calls) expect(call).toEqual(['weekly-plans', { expire: 0 }]);
  });

  it('lets a throw from revalidateTag reach the caller (it is not swallowed)', () => {
    revalidateTag.mockImplementation(() => {
      throw new Error('static generation store missing');
    });
    expect(() => revalidateWeeklyPlans()).toThrow('static generation store missing');
  });
});
