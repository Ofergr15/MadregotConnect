import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireSession = vi.fn();
const isFeatureEnabled = vi.fn();
const fakeDb = { tag: 'db' };

vi.mock('@/lib/auth-session', () => ({
  requireSession: (...a: unknown[]) => requireSession(...a),
  authError: (r: { status: number }) => Response.json({ error: 'auth' }, { status: r.status }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => isFeatureEnabled(...a) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));

import { readSyncGate, readSyncErr } from '../read-sync-server';

const req = new Request('https://x.test/api/notifications/read-state');

describe('readSyncGate', () => {
  beforeEach(() => {
    requireSession.mockReset();
    isFeatureEnabled.mockReset();
    isFeatureEnabled.mockResolvedValue(true);
  });

  it('passes the session failure straight through', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 401, error: 'no' });
    const r = await readSyncGate(req, false);
    expect(r.denied?.status).toBe(401);
    expect(isFeatureEnabled).not.toHaveBeenCalled();
  });

  it('403 no_athlete when the session has no athlete row', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: null } });
    const r = await readSyncGate(req, false);
    expect(r.denied?.status).toBe(403);
    expect(await r.denied!.json()).toEqual({ error: 'no_athlete', code: 'no_athlete' });
  });

  it('refuses a write while viewing as someone, but allows the read', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: 'a1', viewingAsBy: 'owner' } });
    const w = await readSyncGate(req, true);
    expect(w.denied?.status).toBe(403);
    expect(await w.denied!.json()).toMatchObject({ code: 'view_as' });
    const r = await readSyncGate(req, false);
    expect(r.denied).toBeNull();
  });

  it('404 feature_off when the flag is off for that athlete', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: 'a1' } });
    isFeatureEnabled.mockResolvedValue(false);
    const r = await readSyncGate(req, false);
    expect(r.denied?.status).toBe(404);
    expect(await r.denied!.json()).toMatchObject({ code: 'feature_off' });
    expect(isFeatureEnabled.mock.calls[0][1]).toBe('a1');
  });

  it('returns the verified athlete id and a db on success', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: 'a1' } });
    const r = await readSyncGate(req, true);
    expect(r).toEqual({ denied: null, athleteId: 'a1', db: fakeDb });
  });

  it('readSyncErr shapes error and code identically', async () => {
    const res = readSyncErr(409, 'x');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'x', code: 'x' });
  });
});
