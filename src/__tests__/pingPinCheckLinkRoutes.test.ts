import { describe, it, expect, vi, beforeEach } from 'vitest';

const requireAthlete = vi.fn();
const hostStarts = vi.fn();
const resolveVerifiedCaller = vi.fn();
const isFeatureEnabled = vi.fn();
let cfgRow: unknown = null;

vi.mock('@/lib/auth-session', () => ({
  requireAthlete: (...a: unknown[]) => requireAthlete(...a),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/runs/together-server', () => ({ hostStarts: (...a: unknown[]) => hostStarts(...a) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (...a: unknown[]) => resolveVerifiedCaller(...a) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => isFeatureEnabled(...a) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: cfgRow }) }) }) }),
  }),
}));

import { GET as ping } from '@/app/api/ping/route';
import { POST as pinCheck } from '@/app/api/runs/meetups/pin-check/route';
import { GET as link } from '@/app/api/race-live/[eventId]/link/route';

beforeEach(() => {
  vi.clearAllMocks();
  cfgRow = null;
});

describe('GET /api/ping', () => {
  it('answers 204 with no body and forbids caching', async () => {
    const res = ping();
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });
});

describe('POST /api/runs/meetups/pin-check', () => {
  const post = (body: unknown) =>
    pinCheck(new Request('http://x/api/runs/meetups/pin-check', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));

  it('passes the auth failure straight through', async () => {
    requireAthlete.mockResolvedValue({ ok: false, status: 401, error: 'no session' });
    const res = await post({ lat: 1, lng: 1 });
    expect(res.status).toBe(401);
    expect(hostStarts).not.toHaveBeenCalled();
  });

  it('rejects a missing, malformed or non-numeric position with 400', async () => {
    requireAthlete.mockResolvedValue({ ok: true, user: { athleteId: 'a1' } });
    for (const b of ['not json', {}, { lat: '32.1', lng: 34.8 }, { lat: 32.1 }]) {
      expect((await post(b)).status).toBe(400);
    }
    expect(hostStarts).not.toHaveBeenCalled();
  });

  it('warns only for a pin near where the caller usually starts, and returns just a boolean', async () => {
    requireAthlete.mockResolvedValue({ ok: true, user: { athleteId: 'a1' } });
    const home = { lat: 32.0853, lng: 34.7818 };
    hostStarts.mockResolvedValue([home, home, { ...home }, { lat: 32.3, lng: 34.9 }]);

    const near = await (await post({ lat: 32.0855, lng: 34.7819 })).json();
    expect(near).toEqual({ homeWarning: true });

    const far = await (await post({ lat: 32.2, lng: 34.9 })).json();
    expect(far).toEqual({ homeWarning: false });
    expect(hostStarts).toHaveBeenCalledWith(expect.anything(), 'a1', expect.any(String));
  });

  it('says no warning when there is no frequent start yet', async () => {
    requireAthlete.mockResolvedValue({ ok: true, user: { athleteId: 'a1' } });
    hostStarts.mockResolvedValue([{ lat: 32.0853, lng: 34.7818 }]);
    expect(await (await post({ lat: 32.0853, lng: 34.7818 })).json()).toEqual({ homeWarning: false });
  });
});

describe('GET /api/race-live/[eventId]/link', () => {
  const call = () => link(new Request('http://x') as never, { params: Promise.resolve({ eventId: 'e1' }) });
  const hours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();

  it('shows no button to someone who is not signed in', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: true });
    expect(await (await call()).json()).toEqual({ button: null });
  });

  it('shows no button when the flag is off for a member', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { isStaff: false, isSuperUser: false, athleteId: 'a1' } });
    isFeatureEnabled.mockResolvedValue(false);
    cfgRow = { active: true, poll_from: hours(-1), poll_to: hours(1) };
    expect(await (await call()).json()).toEqual({ button: null });
  });

  it('lets staff see "live" during the window without consulting the flag', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { isStaff: true, isSuperUser: false, athleteId: 's1' } });
    cfgRow = { active: true, poll_from: hours(-1), poll_to: hours(1) };
    expect(await (await call()).json()).toEqual({ button: 'live' });
    expect(isFeatureEnabled).not.toHaveBeenCalled();
  });

  it('shows "results" after the window and nothing when the race has no config', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { isStaff: true, isSuperUser: false, athleteId: 's1' } });
    cfgRow = { active: true, poll_from: hours(-5), poll_to: hours(-2) };
    expect(await (await call()).json()).toEqual({ button: 'results' });
    cfgRow = null;
    expect(await (await call()).json()).toEqual({ button: null });
  });

  it('degrades to no button instead of failing when the lookup throws', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { isStaff: false, isSuperUser: false, athleteId: 'a1' } });
    isFeatureEnabled.mockRejectedValue(new Error('boom'));
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ button: null });
  });
});
