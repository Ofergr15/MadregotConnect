import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The plan behind the week story, the weekly summary and the profile's plan km. Not read is not "no plan": the week
 * was then only its one-day session, and 10 km of a 50 km week read as all of it.
 */
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), ownPlanRowsCount: async () => true }));
vi.mock('@/lib/day-session/week-merge', async (orig) => ({
  ...(await orig<object>()),
  daySessionWorkouts: async () => [{
    dayOfWeek: 2, name: 'Tempo', workoutKey: 'day:2026-12-22',
    steps: [{ stepOrder: 1, type: 'active', durationType: 'distance', durationValue: 10_000, targetType: 'no_target' }],
  }],
}));
const { clubWeek, planBreakdownFor } = await import('@/lib/week-story/server');

const db = (result: { data: unknown; error: { message: string } | null }) => {
  const q: unknown = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok) : () => q) });
  return { from: () => q } as unknown as SupabaseClient;
};

describe('clubWeek', () => {
  it('the members not read: an error, and the next reader asks again', async () => {
    const w = { weekStart: '2026-12-20', weekEnd: '2026-12-26' };
    await expect(clubWeek(db({ data: null, error: { message: 'down' } }), w)).rejects.toThrow('down');
    expect(await clubWeek(db({ data: [], error: null }), w)).toMatchObject({ km: 0, runners: 0 });
  });
});

describe('planBreakdownFor', () => {
  it('the plan not read: an error, not a week of one session', async () => {
    await expect(planBreakdownFor(db({ data: null, error: { message: 'down' } }), 'me', '2026-12-20', { isStaff: false })).rejects.toThrow('down');
  });
  it('no plan: the one-day session is the week', async () => {
    const week = await planBreakdownFor(db({ data: [], error: null }), 'me', '2026-12-20', { isStaff: false });
    expect(week?.sessions).toHaveLength(1);
  });
});
