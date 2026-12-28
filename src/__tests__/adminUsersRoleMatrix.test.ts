// B11: role-mutation authorization matrix for PUT /api/admin/users (Settings → Users).
// FIXTURE only. canGrantAdmin is stubbed to one fixture address; no real account.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';

let unread: boolean | 'after' = false;
const db: ReturnType<typeof createMemoryDb> = createMemoryDb({ fail: (q) => (unread && q.op === 'select' && /status/.test(q.columns ?? '') && (unread !== 'after' || db.log.some((l) => l.op === 'update')) ? { message: 'timeout' } : null), schema: { athletes: ['id', 'email', 'role', 'extra_roles', 'status', 'approved'] } });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), canGrantAdmin: (e?: string | null) => e === 'granter@example.test' }));
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: async () => caller }));

const who = (role: string, isStaff: boolean, email = `${role}@example.test`, isSuperUser = false) =>
  ({ denied: null, caller: { athleteId: role, role, isStaff, isSuperUser, email } });
const put = async (email: string, role: string) => {
  const { PUT } = await import('@/app/api/admin/users/route');
  const res = await PUT(new Request('http://x/api/admin/users', { method: 'PUT', body: JSON.stringify({ email, role }) }));
  return res.status;
};
const roleOf = (e: string) => db.tables.athletes.find((r) => r.email === e)!.role;

beforeEach(() => {
  db.log.length = 0;
  db.tables.athletes.length = 0;
  db.tables.athletes.push(
    { id: '1', email: 'runner@example.test', role: 'runner', status: 'active' },
    { id: '2', email: 'coach2@example.test', role: 'coach', status: 'active' },
    { id: '3', email: 'admin2@example.test', role: 'admin', status: 'active' },
  );
});

describe('PUT /api/admin/users role matrix', () => {
  it('anonymous (denied by the verifier) -> its status; nothing changes', async () => {
    caller = { denied: NextResponse.json({ error: 'x' }, { status: 401 }), caller: {} };
    expect(await put('runner@example.test', 'coach')).toBe(401);
    expect(roleOf('runner@example.test')).toBe('runner');
  });
  it('a runner -> 403', async () => {
    caller = who('runner', false);
    expect(await put('runner@example.test', 'coach')).toBe(403);
  });
  it('400 for an unknown role, including academy_coach (not grantable here)', async () => {
    caller = who('admin', true);
    expect(await put('runner@example.test', 'superadmin')).toBe(400);
    expect(await put('runner@example.test', 'academy_coach')).toBe(400);
  });
  it('404 for an unknown email; FINDING: the lookup is case-sensitive', async () => {
    caller = who('admin', true);
    expect(await put('nobody@example.test', 'coach')).toBe(404);
    expect(await put('RUNNER@example.test', 'coach')).toBe(404);
  });
  // Q-187 (owner decision 18.12): role changes are admin-only. These two were FINDINGs — any staff member could.
  it.each(['coach', 'academy_coach'])('a %s can no longer change a role (403, nothing changes)', async (r) => {
    caller = who(r, true);
    expect(await put('runner@example.test', 'coach')).toBe(403);
    expect(roleOf('runner@example.test')).toBe('runner');
    expect(await put('coach2@example.test', 'runner')).toBe(403);
    expect(roleOf('coach2@example.test')).toBe('coach');
  });
  it('an admin can promote a runner to coach and demote a coach', async () => {
    caller = who('admin', true);
    expect(await put('runner@example.test', 'coach')).toBe(200);
    expect(roleOf('runner@example.test')).toBe('coach');
    expect(await put('coach2@example.test', 'runner')).toBe(200);
  });
  it('the super user can change a non-admin role', async () => {
    caller = who('runner', true, 'owner-via-strava@example.test', true);
    expect(await put('runner@example.test', 'coach')).toBe(200);
  });
  it('a non-granter admin cannot grant OR remove admin', async () => {
    caller = who('admin', true);
    expect(await put('runner@example.test', 'admin')).toBe(403);
    expect(await put('admin2@example.test', 'runner')).toBe(403);
    expect(roleOf('admin2@example.test')).toBe('admin');
  });
  it('FINDING: a super-user whose address is not the granter is still refused admin (email check, not isSuperUser)', async () => {
    caller = who('runner', true, 'owner-via-strava@example.test', true);
    expect(await put('runner@example.test', 'admin')).toBe(403);
  });
  it('S66 (B5): nobody takes the admin role from themselves, so the last admin stays one', async () => {
    caller = { denied: null, caller: { ...who('admin', true, 'granter@example.test').caller, athleteId: '3' } };
    for (const role of ['runner', 'coach', 'viewer']) {
      expect(await put('admin2@example.test', role)).toBe(400);
      expect(roleOf('admin2@example.test')).toBe('admin');
    }
    expect(await put('admin2@example.test', 'admin')).toBe(200);
  });
  it('the last admin is not removed by anybody; one who left the club does not count, one beside another role does', async () => {
    caller = who('runner', true, 'granter@example.test', true);
    db.tables.athletes.push({ id: '4', email: 'left@example.test', role: 'admin', status: 'removed' });
    expect(await put('admin2@example.test', 'runner')).toBe(400);
    expect(roleOf('admin2@example.test')).toBe('admin');
    db.tables.athletes.push({ id: '5', email: 'both@example.test', role: 'coach', extra_roles: ['admin'], status: 'active' });
    expect(await put('admin2@example.test', 'runner')).toBe(200);
  });
  it.each([['invited', 'invited', true], ['paused', 'paused', true], ['disconnected', 'disconnected', true], ['not approved', 'active', false]])('another admin who can not sign in today does not count: %s', async (_n, status, approved) => {
    caller = who('runner', true, 'granter@example.test', true);
    const other = { id: '4', email: 'other@example.test', role: 'admin', status, approved } as Record<string, unknown>;
    db.tables.athletes.push(other, { ...other, id: '5', email: 'beside@example.test', role: 'coach', extra_roles: ['admin'] });
    expect(await put('admin2@example.test', 'runner')).toBe(400);
    expect(roleOf('admin2@example.test')).toBe('admin');
    Object.assign(other, { status: 'active', approved: true });
    expect(await put('admin2@example.test', 'runner')).toBe(200);
  });
  it('two admins taken off at one moment: one of them stays', async () => {
    caller = who('runner', true, 'granter@example.test', true);
    db.tables.athletes.push({ id: '4', email: 'admin3@example.test', role: 'admin', status: 'active' });
    const answers = await Promise.all([put('admin2@example.test', 'runner'), put('admin3@example.test', 'runner')]);
    expect(answers).toContain(400);
    expect([roleOf('admin2@example.test'), roleOf('admin3@example.test')]).toContain('admin');
  });
  it('the admins can not be read after the save: the role goes back', async () => {
    caller = who('runner', true, 'granter@example.test', true);
    db.tables.athletes.push({ id: '4', email: 'admin3@example.test', role: 'admin', status: 'active' });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    unread = 'after';
    try {
      expect(await put('admin2@example.test', 'runner')).toBe(500);
      expect(roleOf('admin2@example.test')).toBe('admin');
    } finally { unread = false; quiet.mockRestore(); }
  });
  it('the role was changed by somebody else before it could go back: not said to be back', async () => {
    caller = who('runner', true, 'granter@example.test', true);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.tables.athletes.push({ id: '4', email: 'admin3@example.test', role: 'admin', status: 'active' });
    const from = db.client.from.bind(db.client);
    let wrote = false;
    const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      const update = q.update.bind(q);
      q.update = (row: object) => {
        // The other admin goes, and another save lands, between this save and its way back.
        if (wrote) Object.assign(db.tables.athletes.find((r) => r.email === 'admin2@example.test')!, { role: 'coach' });
        wrote = true;
        Object.assign(db.tables.athletes.find((r) => r.id === '4')!, { status: 'paused' });
        return update(row);
      };
      return q;
    }) as never);
    try {
      expect(await put('admin2@example.test', 'runner')).toBe(500);
      expect(roleOf('admin2@example.test')).toBe('coach');
    } finally { spy.mockRestore(); quiet.mockRestore(); }
  });
  it('whether there is another admin can not be read: nothing changes', async () => {
    caller = who('admin', true, 'granter@example.test');
    unread = true;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await put('admin2@example.test', 'runner')).toBe(500);
      expect(roleOf('admin2@example.test')).toBe('admin');
    } finally { unread = false; quiet.mockRestore(); }
  });
  it('the granter address can grant and remove admin', async () => {
    caller = who('admin', true, 'granter@example.test');
    expect(await put('runner@example.test', 'admin')).toBe(200);
    expect(await put('admin2@example.test', 'coach')).toBe(200);
  });
});
