import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

// composerGate (lib/scheduled-composer/gate.ts): staff may read the scheduled list; writing it
// needs an admin or the super user (Q-187; approvers could before) and is refused while viewing as somebody.

type Caller = Record<string, unknown>;
let staff: { denied: NextResponse | null; caller: Caller };

vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => staff,
}));

import { composerGate } from '@/lib/scheduled-composer/gate';

const req = new Request('http://localhost/api/admin/scheduled');
const allow = (caller: Caller) => { staff = { denied: null, caller }; };

beforeEach(() => { allow({}); });

describe('composerGate', () => {
  it('passes the staff gate refusal straight through, for reads and writes', async () => {
    const denied = NextResponse.json({ error: 'nope' }, { status: 401 });
    staff = { denied, caller: {} };
    expect((await composerGate(req, false)).denied).toBe(denied);
    expect((await composerGate(req, true)).denied).toBe(denied);
  });

  it('lets any staff member read, even a plain coach or someone viewing as', async () => {
    allow({ role: 'coach', viewingAsBy: 'someone' });
    expect((await composerGate(req, false)).denied).toBeNull();
  });

  it('refuses a write while viewing as somebody, even for the super user', async () => {
    allow({ isSuperUser: true, viewingAsBy: 'owner' });
    const { denied } = await composerGate(req, true);
    expect(denied?.status).toBe(403);
    expect(await denied!.json()).toEqual({ error: 'read-only while viewing as' });
  });

  it('refuses a write from a plain coach', async () => {
    allow({ role: 'coach', roles: ['coach'] });
    const { denied } = await composerGate(req, true);
    expect(denied?.status).toBe(403);
    expect(await denied!.json()).toEqual({ error: 'Not authorized.' });
  });

  it('refuses a write from an approver who is not an admin (Q-187, owner decision 18.12)', async () => {
    allow({ canApprove: true, role: 'coach', roles: ['coach'] });
    const { denied } = await composerGate(req, true);
    expect(denied?.status).toBe(403);
  });

  it.each([
    ['super user', { isSuperUser: true }],
    ['admin role', { role: 'admin' }],
    ['admin as an extra role', { role: 'coach', roles: ['coach', 'admin'] }],
  ])('lets a %s write', async (_n, caller) => {
    allow(caller);
    const res = await composerGate(req, true);
    expect(res.denied).toBeNull();
    expect(res.caller).toBe(caller);
  });
});
