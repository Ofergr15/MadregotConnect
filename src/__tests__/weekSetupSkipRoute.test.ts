import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/week-setup/skip — "לא השבוע". Only nutrition / polls / message may be skipped, the
 * step's owner section decides who may change it, and the skip lands in the week's log.
 */

const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: (req: Request) => requireStaffCaller(req),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

const loadOwners = vi.fn();
const logWeek = vi.fn();
const whoOf = vi.fn();
vi.mock('@/lib/week-setup/server', () => ({
  loadOwners: (...a: unknown[]) => loadOwners(...a),
  logWeek: (...a: unknown[]) => logWeek(...a),
  whoOf: (...a: unknown[]) => whoOf(...a),
}));

const { POST } = await import('@/app/api/week-setup/skip/route');

const post = (body: unknown) =>
  POST(new Request('http://x/api/week-setup/skip', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));

const coach = { athleteId: 'c1', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
const admin = { athleteId: 'a1', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false };

beforeEach(() => {
  vi.clearAllMocks();
  requireStaffCaller.mockResolvedValue({ denied: null, caller: coach });
  loadOwners.mockResolvedValue({});
  whoOf.mockResolvedValue({ athleteId: 'c1', name: 'Synthetic Coach' });
  logWeek.mockResolvedValue(undefined);
});

describe('POST /api/week-setup/skip', () => {
  it('returns the gate\'s answer for a caller who is not staff', async () => {
    const denied = new Response('no', { status: 403 });
    requireStaffCaller.mockResolvedValue({ denied, caller: null });
    const res = await post({ week: '2026-12-20', step: 'polls' });
    expect(res.status).toBe(403);
    expect(logWeek).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed JSON', '{not json'],
    ['no body fields', {}],
    ['a bad date', { week: '2026-13-45', step: 'polls' }],
    ['a non-string week', { week: 20261220, step: 'polls' }],
    ['an unknown step', { week: '2026-12-20', step: 'bogus' }],
    ['a step that cannot be skipped', { week: '2026-12-20', step: 'workouts' }],
    ['the watches step', { week: '2026-12-20', step: 'watches' }],
  ])('400 for %s', async (_n, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(logWeek).not.toHaveBeenCalled();
  });

  it.each(['nutrition', 'polls', 'message'])('logs a skip of %s', async (step) => {
    const res = await post({ week: '2026-12-20', step });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(logWeek).toHaveBeenCalledWith(expect.anything(), '2026-12-20', { athleteId: 'c1', name: 'Synthetic Coach' }, step, 'skipped');
  });

  it('logs "unskipped" when undo is set', async () => {
    await post({ week: '2026-12-20', step: 'message', undo: true });
    expect(logWeek).toHaveBeenCalledWith(expect.anything(), '2026-12-20', expect.anything(), 'message', 'unskipped');
  });

  it('403 when the section belongs to the admin and the caller is a coach', async () => {
    loadOwners.mockResolvedValue({ polls: 'admin' });
    const res = await post({ week: '2026-12-20', step: 'polls' });
    expect(res.status).toBe(403);
    expect(logWeek).not.toHaveBeenCalled();
  });

  it('an admin may change an admin-owned section', async () => {
    requireStaffCaller.mockResolvedValue({ denied: null, caller: admin });
    loadOwners.mockResolvedValue({ polls: 'admin' });
    const res = await post({ week: '2026-12-20', step: 'polls' });
    expect(res.status).toBe(200);
    expect(logWeek).toHaveBeenCalledOnce();
  });

  it('the super user counts as admin even without the role', async () => {
    requireStaffCaller.mockResolvedValue({ denied: null, caller: { ...coach, isSuperUser: true } });
    loadOwners.mockResolvedValue({ message: 'admin' });
    const res = await post({ week: '2026-12-20', step: 'message' });
    expect(res.status).toBe(200);
  });
});
