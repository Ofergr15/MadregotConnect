import { beforeEach, describe, expect, it, vi } from 'vitest';

let caller: Record<string, unknown> = { athleteId: 'me', isStaff: false, isSuperUser: false };
let updated: unknown[] = [];
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/me/my-data', async (orig) => ({
  ...(await orig<typeof import('@/lib/me/my-data')>()),
  loadMyData: async () => ({ maxHr: { profileBpm: 190 } }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: () => ({ update: (v: unknown) => { updated.push(v); return { eq: async () => ({ error: null }) }; } }) }),
}));

const { PATCH } = await import('@/app/api/me/my-data/route');
const req = (body: unknown) => new Request('http://x/api/me/my-data', { method: 'PATCH', body: JSON.stringify(body) });

describe('PATCH /api/me/my-data', () => {
  beforeEach(() => { updated = []; caller = { athleteId: 'me', isStaff: false, isSuperUser: false }; });
  it('sets the caller\'s own max heart rate', async () => {
    const res = await PATCH(req({ maxHrBpm: 188 }));
    expect(res.status).toBe(200);
    expect(updated).toEqual([{ max_hr_bpm: 188 }]);
  });
  it('rejects values out of range, fractions and strings; null clears', async () => {
    for (const v of [119, 231, 150.5, '170', undefined]) expect((await PATCH(req({ maxHrBpm: v }))).status).toBe(400);
    expect((await PATCH(req({ maxHrBpm: null }))).status).toBe(200);
    expect(updated).toEqual([{ max_hr_bpm: null }]);
  });
  it('a runner cannot write another athlete; view-as is refused', async () => {
    expect((await PATCH(req({ maxHrBpm: 180, athleteId: 'other' }))).status).toBe(403);
    caller = { athleteId: 'me', viewingAsBy: 'admin', isStaff: false, isSuperUser: false };
    expect((await PATCH(req({ maxHrBpm: 180 }))).status).toBe(404);
    expect(updated).toEqual([]);
  });
  it('staff may write another athlete', async () => {
    caller = { athleteId: 'coach', isStaff: true, isSuperUser: false };
    expect((await PATCH(req({ maxHrBpm: 180, athleteId: 'other' }))).status).toBe(200);
  });
});
