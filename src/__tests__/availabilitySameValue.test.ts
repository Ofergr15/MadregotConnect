import { beforeEach, describe, expect, it, vi } from 'vitest';

/** PUT /api/athletes/[id]/availability with the value that is already there. */

let current: Record<string, unknown> | null;
const updates: Array<Record<string, unknown>> = [];
const notify = vi.fn(async () => {});
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: notify }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  mayActFor: () => true,
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a1', viewingAsBy: null } }),
}));
// The switch `injury_staff_only` is off here: what is new with it on is in injuryStaffOnly.test.ts.
vi.mock('@/lib/athletes/away-server', () => ({ injuryStaffOnly: async () => false }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let patch: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {
        select: () => q, eq: () => q,
        update: (p: Record<string, unknown>) => { patch = p; updates.push(p); return q; },
        maybeSingle: async () => ({ data: current ? { ...current, ...(patch ?? {}) } : null, error: null }),
      };
      return q;
    },
  }),
}));

const { PUT } = await import('@/app/api/athletes/[id]/availability/route');
const put = (availability: string) => PUT(
  new Request('http://x', { method: 'PUT', body: JSON.stringify({ availability }) }),
  { params: Promise.resolve({ id: 'a1' }) },
);

beforeEach(() => {
  updates.length = 0;
  notify.mockClear();
  current = { id: 'a1', name: 'Dana', avatar_url: null, availability: 'injured', availability_set_by: 'coach' };
});

describe('the same value again', () => {
  it('keeps the count of days and tells nobody', async () => {
    const res = await put('injured');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ availability: 'injured', setBy: 'coach' });
    expect(updates).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a real change is written and staff are told', async () => {
    expect(await (await put('paused')).json()).toEqual({ availability: 'paused', setBy: 'self' });
    expect(updates).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('an unknown runner is still 404', async () => {
    current = null;
    expect((await put('injured')).status).toBe(404);
  });
});
