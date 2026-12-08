import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { israelToday } from '@/lib/utils';

/** GET /api/admin/errors — top server errors this week (task 261). Admin / super only. */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/admin/errors/route');
const get = (q = '') => GET(new Request(`http://x/api/admin/errors${q}`));

const COLS = ['fingerprint', 'day', 'source', 'error_name', 'message', 'count', 'first_seen', 'last_seen', 'sample_request_id'];
const today = israelToday();
const daysAgo = (n: number) => israelToday(new Date(Date.now() - n * 86_400_000));
const row = (fingerprint: string, day: string, count: number) => ({
  fingerprint, day, source: `src-${fingerprint}`, error_name: 'Error', message: 'boom <n>', count,
  first_seen: `${day}T08:00:00Z`, last_seen: `${day}T09:00:00Z`, sample_request_id: null,
});
const as = (role: string, isSuperUser = false) =>
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'x', role, roles: [role], isStaff: role !== 'runner', isSuperUser } });

beforeEach(() => {
  db = createMemoryDb({ schema: { server_error_groups: COLS } });
  db.tables.server_error_groups.push(row('a', today, 5), row('a', daysAgo(1), 2), row('b', daysAgo(3), 9), row('b', daysAgo(20), 1), row('old', daysAgo(10), 50));
  as('admin');
});

describe('GET /api/admin/errors', () => {
  it('admin: groups of the last 7 days, most frequent first, new vs seen before', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ready).toBe(true);
    expect(body.days).toHaveLength(7);
    expect(body.days[6]).toBe(today);
    expect(body.total).toBe(16);
    expect(body.groups.map((g: { fingerprint: string; total: number; isNew: boolean }) => [g.fingerprint, g.total, g.isNew]))
      .toEqual([['b', 9, false], ['a', 7, true]]);
    expect(body.groups[1].byDay.slice(-2)).toEqual([2, 5]);
  });

  it('?days= is clamped to 1–30', async () => {
    expect((await (await get('?days=1')).json()).total).toBe(5);
    expect((await (await get('?days=999')).json()).days).toHaveLength(7);
  });

  it.each(['coach', 'academy_coach', 'runner'])('%s is refused', async (role) => {
    as(role);
    expect((await get()).status).toBe(403);
  });

  it('the super user may read', async () => {
    as('runner', true);
    expect((await get()).status).toBe(200);
  });

  it('an unauthenticated caller gets the gate’s answer', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: {} });
    expect((await get()).status).toBe(401);
  });

  it('before migration 397: ready false, not a 500', async () => {
    db = createMemoryDb({ schema: {} });
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ready: false, groups: [] });
  });

  it('the answer carries no person-shaped field', async () => {
    const body = await (await get()).json();
    for (const g of body.groups) {
      expect(Object.keys(g).sort()).toEqual(['byDay', 'errorName', 'fingerprint', 'firstSeen', 'isNew', 'lastSeen', 'message', 'sampleRequestId', 'source', 'total']);
    }
  });
});
