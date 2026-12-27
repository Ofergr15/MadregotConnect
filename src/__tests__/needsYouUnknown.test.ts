// GET /api/admin/needs-you: a count that could not be read is marked, never passed off as "nobody waits".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let failing: string | null = null;
let caller: { role?: string } = {};
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
const { GET } = await import('@/app/api/admin/needs-you/route');
const ask = async () => {
  const res = await GET(new Request('http://x/api/admin/needs-you'));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  failing = null; caller = {};
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: { signup_requests: ['id', 'created_at', 'athlete_id', 'status', 'source'], feedback: ['id', 'status', 'category'], athletes: ['id', 'approved'] },
    fail: (q) => (q.table === failing ? { message: 'timeout' } : null),
  });
  const created_at = new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString();
  db.tables.signup_requests.push({ id: 'r1', created_at, athlete_id: null, status: 'pending', source: 'app' }, { id: 'r2', created_at, athlete_id: 'in', status: 'pending', source: 'app' });
  db.tables.athletes.push({ id: 'in', approved: true });
  db.tables.feedback.push({ id: 'f1', status: 'new' });
});

describe('GET /api/admin/needs-you', () => {
  it('a request to delete an account is counted for an admin only', async () => {
    db.tables.feedback.push({ id: 'f2', status: 'new', category: 'account' });
    expect((await ask()).body.reports).toBe(1);
    caller = { role: 'coach' };
    expect((await ask()).body.reports).toBe(1);
    caller = { role: 'admin' };
    expect((await ask()).body.reports).toBe(2);
  });

  it('all read: the counts, and no mark', async () => {
    expect(await ask()).toEqual({ status: 200, body: { join: 1, joinOldestDays: 3, reports: 1 } });
  });

  it.each(['signup_requests', 'athletes'])('%s not read: how many wait is not known, the reports still are', async (table) => {
    failing = table;
    const { status, body } = await ask();
    expect(status).toBe(200);
    expect(body).toMatchObject({ joinUnknown: true, reports: 1 });
    expect(body).not.toHaveProperty('reportsUnknown');
    // The phones out there expect numbers.
    expect([typeof body.join, typeof body.joinOldestDays]).toEqual(['number', 'number']);
  });

  it('feedback not read: the reports are not known, the requests still are', async () => {
    failing = 'feedback';
    expect((await ask()).body).toEqual({ join: 1, joinOldestDays: 3, reports: 0, reportsUnknown: true });
  });
});
