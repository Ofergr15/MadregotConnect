import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The two import routes of the program are the super user's. Anybody else is refused before the database, the files and the reader. */
let user: Record<string, unknown> | null;
const db = vi.fn(), read = vi.fn(), written = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { db(); return { from: () => { throw new Error('reached'); } }; } }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: async () => { read(); return { workouts: [] }; } }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => { written(); } }));
vi.mock('fs', async (orig) => ({ ...(await orig<object>()), existsSync: () => true, readFileSync: () => Buffer.from('pdf') }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));
const routes = { 'import-program': await import('@/app/api/plans/import-program/route'), reimport: await import('@/app/api/plans/reimport/route') };
const post = (r: keyof typeof routes) => routes[r].POST(new Request('http://x', { method: 'POST', body: '{}' }));

beforeEach(() => { vi.clearAllMocks(); });

describe.each(['import-program', 'reimport'] as const)('POST /api/plans/%s', (r) => {
  it.each([
    ['an admin', { role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false }],
    ['a coach', { role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false }],
    ['a runner', { role: 'athlete', roles: [], isStaff: false, isSuperUser: false }],
  ])('%s is refused and nothing is touched', async (_n, who) => {
    user = { athleteId: 'a', ...who };
    const res = await post(r);
    expect([res.status, await res.json()]).toEqual([403, { error: 'Super user access required', code: 'super_user_required' }]);
    for (const touched of [db, read, written]) expect(touched).not.toHaveBeenCalled();
  });
  it('no session: 401, and nothing is touched', async () => {
    user = null;
    expect((await post(r)).status).toBe(401);
    expect(db).not.toHaveBeenCalled();
  });
  it('the super user reaches the import: its five weeks', async () => {
    user = { athleteId: 'o', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true };
    const res = await post(r);
    expect(res.status).toBe(200);
    expect((await res.json()).results).toHaveLength(5);
    expect(db).toHaveBeenCalledTimes(1);
  });
});
