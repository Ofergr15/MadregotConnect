import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PUT /api/week-setup/override — this week's change to one automatic notification.
 * Staff only; a section the admin keeps for themselves is refused for a coach.
 * Synthetic data only.
 */

const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: (r: Request) => requireStaffCaller(r) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

const loadOverrides = vi.fn();
const loadOwners = vi.fn();
const writeSetting = vi.fn();
const logWeek = vi.fn();
vi.mock('@/lib/week-setup/server', () => ({
  // The read, the change and the write are one step there (weekOverridesTwoPeople.test.ts).
  changeOverrides: async (db: unknown, change: (s: unknown) => unknown) => writeSetting(db, 'week_notif_overrides', change(await loadOverrides(db))),
  loadOwners: (...a: unknown[]) => loadOwners(...a),
  logWeek: (...a: unknown[]) => logWeek(...a),
  whoOf: async () => 'someone',
}));

const { PUT } = await import('@/app/api/week-setup/override/route');
const put = (body: unknown) => PUT(new Request('http://x/api/week-setup/override', { method: 'PUT', body: JSON.stringify(body) }));
const WEEK = '2026-12-20';

const asCoach = () => requireStaffCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'c1', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } });

beforeEach(() => {
  vi.clearAllMocks();
  asCoach();
  loadOwners.mockResolvedValue({});
  loadOverrides.mockResolvedValue({});
  writeSetting.mockResolvedValue(undefined);
  logWeek.mockResolvedValue(undefined);
});

describe('PUT /api/week-setup/override', () => {
  it('passes the staff denial through and writes nothing', async () => {
    requireStaffCaller.mockResolvedValue({ denied: new Response(null, { status: 403 }) });
    expect((await put({ week: WEEK, key: 'weekStory', value: null })).status).toBe(403);
    expect(writeSetting).not.toHaveBeenCalled();
  });

  it('400 for a bad week, a bad key, or a day outside 0-6', async () => {
    expect((await put({ week: 'x', key: 'weekStory' })).status).toBe(400);
    expect((await put({ week: WEEK, key: 'nonsense' })).status).toBe(400);
    expect((await put({ week: WEEK, key: 'dayBefore:7' })).status).toBe(400);
    expect((await put(null)).status).toBe(400);
  });

  it('403 for a coach when the admin owns the notifications section', async () => {
    loadOwners.mockResolvedValue({ notifications: 'admin' });
    expect((await put({ week: WEEK, key: 'weekStory', value: { off: true } })).status).toBe(403);
    expect(writeSetting).not.toHaveBeenCalled();
  });

  it('an admin may change it even when the admin owns the section', async () => {
    loadOwners.mockResolvedValue({ notifications: 'admin' });
    requireStaffCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false } });
    expect((await put({ week: WEEK, key: 'dayBefore:2', value: { off: true } })).status).toBe(200);
  });

  it('stores a switched-off notification for that week and logs it', async () => {
    const res = await put({ week: WEEK, key: 'eveningBefore:3', value: { off: true } });
    expect(res.status).toBe(200);
    const [, , store] = writeSetting.mock.calls[0];
    expect(store[WEEK]['eveningBefore:3']).toEqual({ off: true });
    expect(logWeek).toHaveBeenCalledTimes(1);
  });

  it('ignores wrong-typed fields in the value', async () => {
    await put({ week: WEEK, key: 'weekStory', value: { title: 5, body: ['x'], hour: 7.5, audience: 1 } });
    const [, , store] = writeSetting.mock.calls[0];
    expect(store[WEEK]?.weekStory ?? {}).toEqual({});
  });

  it('value null removes the slot (back to the default)', async () => {
    loadOverrides.mockResolvedValue({ [WEEK]: { weekStory: { off: true } } });
    expect((await put({ week: WEEK, key: 'weekStory', value: null })).status).toBe(200);
    const [, , store] = writeSetting.mock.calls[0];
    expect(store[WEEK]).toBeUndefined();
  });

  it('500 when the write fails', async () => {
    writeSetting.mockRejectedValue(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await put({ week: WEEK, key: 'weekStory', value: { off: true } })).status).toBe(500);
  });
});
