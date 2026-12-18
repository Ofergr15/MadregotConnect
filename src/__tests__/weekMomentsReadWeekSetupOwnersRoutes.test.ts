import { describe, it, expect, vi, beforeEach } from 'vitest';

const resolveVerifiedCaller = vi.fn();
const requireStaffCaller = vi.fn();
const writeSetting = vi.fn();
let updateResult: { error: { message: string } | null } = { error: null };
const calls: Array<[string, ...unknown[]]> = [];

const chain: Record<string, unknown> = {
  update: (v: unknown) => { calls.push(['update', v]); return chain; },
  eq: (c: string, v: unknown) => { calls.push(['eq', c, v]); return chain; },
  is: (c: string, v: unknown) => { calls.push(['is', c, v]); return Promise.resolve(updateResult); },
};

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (...a: unknown[]) => resolveVerifiedCaller(...a),
  requireStaffCaller: (...a: unknown[]) => requireStaffCaller(...a),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: string) => { calls.push(['from', t]); return chain; } }),
}));
vi.mock('@/lib/week-setup/server', () => ({ writeSetting: (...a: unknown[]) => writeSetting(...a) }));

import { POST as markRead } from '@/app/api/academy/week-moments/read/route';
import { PUT as putOwners } from '@/app/api/week-setup/owners/route';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const json = (body: unknown) => new Request('http://x', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  updateResult = { error: null };
});

describe('POST /api/academy/week-moments/read', () => {
  it('returns the gate response when the caller is not verified', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: Response.json({ error: 'x' }, { status: 401 }) });
    expect((await markRead(json({ momentId: ID }))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('refuses a caller with no athlete row', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: null } });
    expect((await markRead(json({ momentId: ID }))).status).toBe(403);
  });

  it('rejects a missing or malformed momentId before touching the database', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1' } });
    for (const b of ['nope', {}, { momentId: 5 }, { momentId: 'abc' }, { momentId: `${ID}; drop` }]) {
      expect((await markRead(json(b))).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("only ever stamps the caller's own unread receipt", async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1' } });
    const res = await markRead(json({ momentId: ID, athleteId: 'someone-else' }));
    expect(await res.json()).toEqual({ ok: true });
    expect(calls).toContainEqual(['from', 'academy_week_moment_receipts']);
    expect(calls).toContainEqual(['eq', 'moment_id', ID]);
    expect(calls).toContainEqual(['eq', 'athlete_id', 'a1']);
    expect(calls).toContainEqual(['is', 'read_at', null]);
  });

  it('treats an unapplied migration as success but a real failure as 500', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1' } });
    updateResult = { error: { message: 'relation "x" does not exist' } };
    expect((await markRead(json({ momentId: ID }))).status).toBe(200);
    updateResult = { error: { message: 'connection reset' } };
    expect((await markRead(json({ momentId: ID }))).status).toBe(500);
  });
});

describe('PUT /api/week-setup/owners', () => {
  const staff = (over: Record<string, unknown>) => requireStaffCaller.mockResolvedValue({ denied: null, caller: { isSuperUser: false, role: 'coach', ...over } });

  it('returns the gate response for a non-staff caller', async () => {
    requireStaffCaller.mockResolvedValue({ denied: Response.json({ error: 'no' }, { status: 403 }) });
    expect((await putOwners(json({ owners: {} }))).status).toBe(403);
    expect(writeSetting).not.toHaveBeenCalled();
  });

  it('is admin only: a coach cannot change who owns each section', async () => {
    staff({ role: 'coach', roles: ['coach'] });
    const res = await putOwners(json({ owners: { workouts: 'admin' } }));
    expect(res.status).toBe(403);
    expect(writeSetting).not.toHaveBeenCalled();
  });

  it('lets an admin save, dropping unknown sections and values', async () => {
    staff({ role: 'admin' });
    writeSetting.mockResolvedValue(undefined);
    const res = await putOwners(json({ owners: { workouts: 'both', bogus: 'admin', nutrition: 'root' } }));
    expect(res.status).toBe(200);
    const { owners } = await res.json();
    expect(owners.workouts).toBe('both');
    expect(owners.bogus).toBeUndefined();
    expect(owners.nutrition).not.toBe('root');
    expect(writeSetting).toHaveBeenCalledWith(expect.anything(), 'week_owners', owners);
  });

  it('lets the super user save and falls back to defaults on an unparseable body', async () => {
    staff({ role: 'coach', isSuperUser: true });
    writeSetting.mockResolvedValue(undefined);
    const res = await putOwners(json('not json'));
    expect(res.status).toBe(200);
    expect(writeSetting).toHaveBeenCalledTimes(1);
  });

  it('answers 500 when the write fails', async () => {
    staff({ role: 'admin' });
    writeSetting.mockRejectedValue(new Error('db down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await putOwners(json({ owners: {} }))).status).toBe(500);
    spy.mockRestore();
  });
});
