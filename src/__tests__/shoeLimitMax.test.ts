import { describe, it, expect, vi } from 'vitest';

// A 20-digit km limit used to save and then crash the native shoes list on every render.
// The route now refuses anything above 5,000 km before touching the DB.

const db = vi.hoisted(() => ({ createServerClient: vi.fn(() => { throw new Error('db reached'); }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: db.createServerClient, createServerClientWithAuth: db.createServerClient }));
const user = { athleteId: 'a1', name: 'A', email: 'a@x.io', isStaff: true, isSuperUser: true };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }), requireAthlete: async () => ({ ok: true, user }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: user }), requireCallerForAthlete: async () => ({ denied: null, caller: user }), mayActFor: () => true }));

const post = async (body: unknown) => {
  const { POST } = await import('@/app/api/shoes/route');
  return POST(new Request('http://l/api/shoes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
};

describe('shoes POST distance limit cap', { timeout: 30_000 }, () => {
  it('refuses a limit above 5,000 km without reaching the DB', async () => {
    db.createServerClient.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post({ athleteId: 'a1', name: 'Pegasus', distanceLimitKm: 12345678901234567890, alertBeforeKm: 50 });
    expect(res.status).toBe(400);
    expect(db.createServerClient).not.toHaveBeenCalled();
  });

  it('5,000 km passes validation', async () => {
    db.createServerClient.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post({ athleteId: 'a1', name: 'Pegasus', distanceLimitKm: 5000, alertBeforeKm: 50 });
    expect(db.createServerClient).toHaveBeenCalled();
    expect(res.status).not.toBe(400);
  });
});
