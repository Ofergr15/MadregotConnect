import { beforeEach, describe, expect, it, vi } from 'vitest';

/** GET /api/admin/entry-queue: `garmin` on each member, by garminStanding. Synthetic data only. */
const row = (id: string, garmin: boolean, said: unknown) => ({ id, name: id, email: `${id}@example.com`, status: 'active', role: 'runner', approved: true, garmin_auth: garmin, strava_auth: false, setup_progress: said });
const pushReach = vi.hoisted(() => vi.fn(async (): Promise<Map<string, number> | null> => new Map()));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<typeof import('@/lib/push')>()), pushReach }));
/** 189 is not applied: the column is not there. */
let old = false;
let asked: string[] = [];
function from(table: string) {
  let cols = '';
  const b: Record<string, unknown> = {};
  for (const m of ['eq', 'not', 'in', 'order', 'range', 'is']) b[m] = () => b;
  b.select = (c: string) => { cols = c; return b; };
  const answer = () => {
    if (table !== 'athletes') return { data: [], error: null };
    asked.push(cols);
    if (old && cols.includes('setup_progress')) return { data: null, error: { code: '42703', message: 'column athletes.setup_progress does not exist' } };
    const rows = [row('a', true, { garmin: 'none' }), row('b', false, { garmin: 'none' }), row('c', false, null)];
    return { data: cols.includes('setup_progress') ? rows : rows.map(({ setup_progress: _said, ...r }) => r), error: null };
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(answer).then(res, rej);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } } }),
}));
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: () => {} }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'admin', email: 'staff@example.com', isStaff: true, isSuperUser: false, canApprove: true, role: 'admin' } }),
}));
const { GET } = await import('@/app/api/admin/entry-queue/route');
const get = () => GET(new Request('http://x/api/admin/entry-queue'));

const standing = async () => Object.fromEntries((await (await get()).json()).members.map((m: { id: string; garmin: string }) => [m.id, m.garmin]));

beforeEach(() => { old = false; asked = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('garmin on each member', () => {
  it('and whether the whole connection is full, with what is left', async () => {
    pushReach.mockResolvedValueOnce(new Map([['b', 1]]));
    const members = (await (await get()).json()).members as { id: string; connection?: unknown }[];
    expect(members.find((m) => m.id === 'b')?.connection).toEqual({ state: 'partial', missing: ['app', 'photo'] });
    pushReach.mockResolvedValueOnce(null);
    expect((await (await get()).json()).members[0]).not.toHaveProperty('connection');
  });

  it('and which phone, beside a partial connection only', async () => {
    pushReach.mockResolvedValueOnce(new Map([['b', { devices: 1, iphone: true }]]) as never);
    const members = (await (await get()).json()).members as { id: string; phoneKind?: string }[];
    expect(members.find((m) => m.id === 'b')?.phoneKind).toBe('iphone');
    expect(members.find((m) => m.id === 'c')?.phoneKind).toBe('unknown');
    pushReach.mockResolvedValueOnce(null);
    expect((await (await get()).json()).members[0]).not.toHaveProperty('phoneKind');
  });

  it('connected, said there is none, or missing', async () => {
    expect(await standing()).toEqual({ a: 'connected', b: 'none', c: 'missing' });
  });

  it('a database without the column loses only the answer', async () => {
    old = true;
    expect(await standing()).toEqual({ a: 'connected', b: 'missing', c: 'missing' });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('is_academy');
  });
});
