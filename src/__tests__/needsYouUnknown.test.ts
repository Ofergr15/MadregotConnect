// GET /api/admin/needs-you: a count that could not be read is marked, never passed off as "nobody waits".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let failing: string | null = null;
let caller: { role?: string; athleteId?: string } = {};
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
    schema: { signup_requests: ['id', 'created_at', 'athlete_id', 'status', 'source'], feedback: ['id', 'status', 'category', 'context', 'created_at'], athletes: ['id', 'approved'], content_reports: ['id', 'status', 'target_type', 'target_id', 'author_athlete_id', 'created_at'], feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled'] },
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

  it('a report in the feedback queue that is not in the list of the person it is about is not in their number', async () => {
    db.tables.feedback.push({ id: 'f3', status: 'new', context: { kind: 'content_report', targetType: 'workout_share', targetId: 's', authorId: '11111111-1111-4111-8111-111111111111' } });
    caller = { role: 'coach', athleteId: '11111111-1111-4111-8111-111111111111' };
    expect((await ask()).body.reports).toBe(1);
    caller = { role: 'coach', athleteId: 'coach-2' };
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

  it('open reports of the staff list are counted only once chat reports go there: both switches on', async () => {
    const on = (feature: string) => db.tables.feature_enablements.push({ id: feature, feature, scope_type: 'club', scope_id: '*', enabled: true });
    db.tables.content_reports.push({ id: 'c1', status: 'open' }, { id: 'c2', status: 'open' }, { id: 'c3', status: 'actioned' });
    on('chat_reports_in_list');
    expect((await ask()).body.reports).toBe(1);
    on('native_chat_reports_list');
    expect((await ask()).body.reports).toBe(3);
    // One about somebody: not in the number of the person it is about.
    db.tables.content_reports.push({ id: 'c4', status: 'open', target_type: 'photo', target_id: 's', author_athlete_id: 'coach-1' });
    for (const [athleteId, n] of [['coach-1', 3], ['coach-2', 4]] as const) { caller = { role: 'coach', athleteId }; expect((await ask()).body.reports).toBe(n); }
    failing = 'content_reports';
    expect((await ask()).body).toMatchObject({ reports: 1, reportsUnknown: true });
  });
});
