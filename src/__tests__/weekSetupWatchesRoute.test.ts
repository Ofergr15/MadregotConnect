import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * `GET /api/week-setup/watches` — the week's send to the watches, prepared.
 * Pins: staff gate passthrough, week validation, the owner rule (a coach may not
 * send a section the admin owns), the `only` filter dropping non-UUIDs, and the 404.
 */

const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: (r: Request) => requireStaffCaller(r) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
const loadOwners = vi.fn();
vi.mock('@/lib/week-setup/server', () => ({ loadOwners: (...a: unknown[]) => loadOwners(...a) }));
const watchBatches = vi.fn();
vi.mock('@/lib/week-setup/watch-batches', () => ({ watchBatches: (...a: unknown[]) => watchBatches(...a) }));

import { GET } from '@/app/api/week-setup/watches/route';

const ID_A = '11111111-1111-4111-8111-111111111111';
const req = (qs: string) => new Request(`http://x/api/week-setup/watches${qs}`);
const coach = { isSuperUser: false, isStaff: true, role: 'coach', roles: ['coach'] };

const PREPARED = { planId: 'p1', batches: [{ workouts: [{ dayOfWeek: 0 }], athleteIds: [ID_A] }], runners: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  requireStaffCaller.mockResolvedValue({ denied: null, caller: coach });
  loadOwners.mockResolvedValue({ workouts: 'coach' });
  watchBatches.mockResolvedValue(PREPARED);
});

describe('GET /api/week-setup/watches', () => {
  it('returns the gate response untouched when the caller is denied', async () => {
    const denied = new Response('no', { status: 401 });
    requireStaffCaller.mockResolvedValue({ denied, caller: coach });
    expect(await GET(req('?week=2026-12-20'))).toBe(denied);
    expect(watchBatches).not.toHaveBeenCalled();
  });

  it.each(['', '?week=', '?week=not-a-date', '?week=2026-13-45'])('400 for a missing or invalid week (%s)', async (qs) => {
    expect((await GET(req(qs))).status).toBe(400);
    expect(watchBatches).not.toHaveBeenCalled();
  });

  it('403 when the admin owns the workouts and the caller is only a coach', async () => {
    loadOwners.mockResolvedValue({ workouts: 'admin' });
    expect((await GET(req('?week=2026-12-20'))).status).toBe(403);
    expect(watchBatches).not.toHaveBeenCalled();
  });

  it('lets an admin send even when the admin owns the section', async () => {
    loadOwners.mockResolvedValue({ workouts: 'admin' });
    requireStaffCaller.mockResolvedValue({ denied: null, caller: { ...coach, roles: ['admin'] } });
    expect((await GET(req('?week=2026-12-20'))).status).toBe(200);
  });

  it('404 when there is no plan for the week', async () => {
    watchBatches.mockResolvedValue(null);
    expect((await GET(req('?week=2026-12-20'))).status).toBe(404);
  });

  it('passes null when `only` is absent, and only the valid UUIDs when present', async () => {
    await GET(req('?week=2026-12-20'));
    expect(watchBatches).toHaveBeenLastCalledWith(expect.anything(), '2026-12-20', null);
    await GET(req(`?week=2026-12-20&only=${ID_A},junk,`));
    expect(watchBatches).toHaveBeenLastCalledWith(expect.anything(), '2026-12-20', [ID_A]);
    await GET(req('?week=2026-12-20&only=junk'));
    expect(watchBatches).toHaveBeenLastCalledWith(expect.anything(), '2026-12-20', null);
  });

  it('returns the prepared batches as JSON', async () => {
    const res = await GET(req('?week=2026-12-20'));
    expect(await res.json()).toEqual(PREPARED);
  });

  // It answered 200 with `batches: []`, the screen posted that, and the coach was told it was sent.
  it('409 nothing_to_send when no runner would get anything', async () => {
    watchBatches.mockResolvedValue({ planId: 'p1', batches: [], runners: 0 });
    const res = await GET(req('?week=2026-12-20'));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('nothing_to_send');
  });
});
