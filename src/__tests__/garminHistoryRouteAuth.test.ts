import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PATCH /api/garmin/sync-activities?mode=history: an admin or the super user, for one named
 * member. Its callers are the settings screen (GarminHistoryImport) and the app's member sheet
 * (Mgmt67/GarminHistory.swift), and both always send athleteId.
 */
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/youth/no-gps-store', async (orig) => ({ ...(await orig<object>()), youthGpsStoreGuard: async () => () => false }));
const walk = vi.fn(async (_s: unknown, _o: unknown) => ({ athletes: [], imported: 0, more: false }));
vi.mock('@/lib/garmin/history-backfill', () => ({ backfillGarminHistory: (s: unknown, o: unknown) => walk(s, o) }));
const workoutIds = vi.fn(async () => ({ updated: 0 }));
vi.mock('@/lib/garmin/workout-id-backfill', () => ({ backfillGarminWorkoutIds: () => workoutIds() }));

const { PATCH } = await import('@/app/api/garmin/sync-activities/route');
const patch = (query: string) => PATCH(new Request(`https://madregot.app/api/garmin/sync-activities?${query}`, { method: 'PATCH' }));

const coach = { athleteId: 'c1', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
beforeEach(() => { walk.mockClear(); workoutIds.mockClear(); });

describe('mode=history', () => {
  it.each([
    ['a coach', coach, 'a1'],
    ['a coach for themself', coach, 'c1'],
    ['a member for themself', { athleteId: 'a1', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false }, 'a1'],
  ])('refuses %s', async (_label, who, target) => {
    caller = who;
    expect((await patch(`mode=history&athleteId=${target}`)).status).toBe(403);
    expect(walk).not.toHaveBeenCalled();
  });

  it.each([
    ['an admin', { ...coach, role: 'admin', roles: ['admin'] }],
    ['a coach who is also an admin', { ...coach, roles: ['coach', 'admin'] }],
    ['the super user', { ...coach, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: true }],
  ])('lets %s run it for one member, and only with athleteId', async (_label, who) => {
    caller = who;
    expect((await patch('mode=history')).status).toBe(400);
    expect(walk).not.toHaveBeenCalled();
    expect((await patch('mode=history&athleteId=a1&pages=4&fromPage=5')).status).toBe(200);
    expect(walk).toHaveBeenCalledWith(expect.anything(), { athleteId: 'a1', maxPages: 4, fromPage: 5, rematch: false });
  });

  it('the other modes stay open to staff', async () => {
    caller = coach;
    expect((await patch('mode=workout')).status).toBe(200);
    expect(workoutIds).toHaveBeenCalled();
  });
});
