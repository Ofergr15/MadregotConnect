import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The staff system screen must be able to tell "off" / "0" from "the read failed":
 *  - GET /api/maintenance and GET /api/admin/overview say `maintenanceKnown: false` when the setting could not be read,
 *    while `maintenance`, `allowed` and the API gate stay exactly fail-open;
 *  - `syncedLast24h` is null when its count failed (0 = nothing arrived);
 *  - the watch delivery rate has a 24-hour value beside the all-time one.
 */
interface Q { table: string; head: boolean; ops: Array<[string, string, unknown?]> }
interface A { data?: unknown; count?: number | null; error?: unknown }
let answer: (q: Q) => A = () => ({});
const asked: Q[] = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Q = { table, head: false, ops: [] };
      const b: Record<string, unknown> = {};
      for (const m of ['eq', 'in', 'or', 'is', 'gte', 'lte', 'order', 'range']) b[m] = (c: string, v: unknown) => { q.ops.push([m, c, v]); return b; };
      b.select = (_c: string, o?: { head?: boolean }) => { q.head = !!o?.head; return b; };
      b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
        asked.push(q);
        return Promise.resolve({ data: null, count: null, error: null, ...answer(q) }).then(ok, bad);
      };
      return b;
    },
  }),
}));
vi.mock('@/lib/analytics/posthog-server', () => ({ fetchAppOpens: async () => null }));
vi.mock('@/lib/result-approval/notify', () => ({ waitingCount: async () => 7 }));
let staff = true;
let staffRole = 'admin';
const user = { email: 'a@x.test', athleteEmail: null, athleteId: 'a1', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, canApprove: true, isCoreRunner: false };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => (user.athleteId === 'none' ? { ok: false, status: 401 } : { ok: true, user: { ...user, isStaff: staff, role: staff ? staffRole : 'runner', roles: [] } }),
}));

const { clearMaintenanceCache, maintenanceBlocks, readMaintenance } = await import('@/lib/maintenance');
const maintenance = await import('@/app/api/maintenance/route');
const overview = await import('@/app/api/admin/overview/route');
const req = (p: string) => new Request(`https://x.test${p}`, { headers: { authorization: 'Bearer t' } });

const setting = (value: string): A => ({ data: [{ key: 'maintenance_mode', value }] });
const FAILED: A = { error: { code: '57014', message: 'timeout' } };
const has = (q: Q, m: string, c: string) => q.ops.some(([op, col]) => op === m && col === c);

beforeEach(() => {
  clearMaintenanceCache();
  asked.length = 0;
  staff = true;
  staffRole = 'admin';
  user.athleteId = 'a1';
});

describe('GET /api/maintenance', () => {
  const get = async () => (await maintenance.GET(req('/api/maintenance'))).json();

  it('a read answer is known, on or off, and so is a setting nobody ever wrote', async () => {
    answer = () => setting('off');
    expect(await get()).toEqual({ maintenance: false, maintenanceKnown: true, allowed: true, identified: true, superUser: false, allowlist: [] });
    clearMaintenanceCache();
    answer = () => setting('on');
    expect(await get()).toMatchObject({ maintenance: true, maintenanceKnown: true, allowed: false });
    clearMaintenanceCache();
    answer = () => ({ data: [] });
    expect(await get()).toMatchObject({ maintenance: false, maintenanceKnown: true });
  });

  it('a failed read: the old fields as before, plus maintenanceKnown false, signed in or not', async () => {
    answer = () => FAILED;
    expect(await get()).toEqual({ maintenance: false, maintenanceKnown: false, allowed: true, identified: true, superUser: false, allowlist: [] });
    user.athleteId = 'none';
    expect(await get()).toEqual({ maintenance: false, maintenanceKnown: false, allowed: true, identified: false, superUser: false });
  });

  it('the gate still fails open, and the failure is not cached', async () => {
    answer = () => FAILED;
    const state = await readMaintenance();
    expect(state).toEqual({ on: false, allow: [], known: false });
    expect(maintenanceBlocks({ athleteId: 'someone' }, state)).toBe(false);
    answer = () => setting('on');
    expect(maintenanceBlocks({ athleteId: 'someone' }, await readMaintenance())).toBe(true);
  });
});

describe('GET /api/admin/overview', () => {
  const get = async () => (await overview.GET(req('/api/admin/overview'))).json();
  const base = (q: Q): A => {
    if (q.table === 'app_settings') return setting('off');
    if (q.table === 'athlete_activities') return q.head ? { count: 4 } : { data: [] };
    if (q.table === 'workout_deliveries') {
      const day = has(q, 'gte', 'created_at');
      return { count: has(q, 'eq', 'status') ? (day ? 1 : 90) : day ? 4 : 100 };
    }
    return q.head ? { count: 1 } : { data: [{ id: 'a1' }] };
  };

  it('all read: known, the count, and both delivery rates', async () => {
    answer = base;
    const b = await get();
    expect(b.system).toEqual({ maintenance: false, maintenanceKnown: true, syncedLast24h: 4 });
    expect(b.club).toMatchObject({ deliverySuccessRate: 90, deliverySuccessRate24h: 25, deliveryCount24h: 4 });
    const since = asked.find((q) => q.table === 'workout_deliveries' && has(q, 'gte', 'created_at'))!.ops.find(([op]) => op === 'gte')![2] as string;
    expect(Math.abs(Date.now() - Date.parse(since) - 86_400_000)).toBeLessThan(60_000);
  });

  it('a failed setting read or sync count is "not known", never off / 0; a real 0 stays 0', async () => {
    answer = (q) => (q.table === 'app_settings' || (q.table === 'athlete_activities' && q.head) ? FAILED : base(q));
    expect((await get()).system).toEqual({ maintenance: false, maintenanceKnown: false, syncedLast24h: null });
    answer = (q) => (q.table === 'athlete_activities' && q.head ? { count: 0 } : base(q));
    expect((await get()).system.syncedLast24h).toBe(0);
  });

  it('a failed count of what waits is "not known", never 0; the members not read fail the answer', async () => {
    answer = (q) => (['signup_requests', 'weekly_plans', 'feedback'].includes(q.table) ? FAILED : base(q));
    expect((await get()).attention).toMatchObject({ pendingRegistrations: null, openReports: null, nextWeekPublished: null });
    answer = (q) => (q.table === 'workout_deliveries' && has(q, 'eq', 'status') ? FAILED : base(q));
    expect((await get()).club.deliverySuccessRate).toBeNull();
    answer = (q) => (q.table === 'athletes' && !q.head ? FAILED : base(q));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect(await get()).toEqual({ error: 'Failed to build admin overview' });
  });

  it('24-hour delivery: nothing sent and a failed count can be told apart', async () => {
    answer = (q) => (q.table === 'workout_deliveries' && has(q, 'gte', 'created_at') ? { count: 0 } : base(q));
    expect((await get()).club).toMatchObject({ deliverySuccessRate: 90, deliverySuccessRate24h: null, deliveryCount24h: 0 });
    for (const status of [true, false]) {
      answer = (q) => (q.table === 'workout_deliveries' && has(q, 'gte', 'created_at') && has(q, 'eq', 'status') === status ? FAILED : base(q));
      expect((await get()).club).toMatchObject({ deliverySuccessRate: 90, deliverySuccessRate24h: null, deliveryCount24h: null });
    }
  });

  it("next week is published only when the club's own week is, not when one trainee's was sent (S62)", async () => {
    const club = (n: number) => (q: Q) => (q.table === 'weekly_plans' ? { count: q.ops.some(([op, col, v]) => op === 'is' && col === 'athlete_id' && v === null) ? n : n + 1 } : base(q));
    answer = club(0);
    expect(JSON.stringify(await get())).toContain('"nextWeekPublished":false');
    answer = club(1);
    expect(JSON.stringify(await get())).toContain('"nextWeekPublished":true');
  });

  it('results that wait for an admin: the count for an admin, null for a coach (item 135)', async () => {
    answer = base;
    expect((await get()).attention.resultApprovals).toBe(7);
    staffRole = 'coach';
    expect((await get()).attention.resultApprovals).toBeNull();
  });

  it('staff only, as before', async () => {
    staff = false;
    answer = base;
    expect((await overview.GET(req('/api/admin/overview'))).status).toBe(403);
  });
});
