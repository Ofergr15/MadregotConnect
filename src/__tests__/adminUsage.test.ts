// GET /api/admin/usage: the super user alone, only stored data, and nobody under 21 by name. FIXTURE rows only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, SERVER_READ_FEATURES } from '@/lib/features/flags';
import { neverPersisted } from '@/lib/swr-persist';

let broken = '';
const db = createMemoryDb({ fail: (q) => (q.table === broken ? { message: 'timeout' } : null), schema: {
  athletes: ['id', 'coach_id', 'name', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'last_seen_at', 'first_seen_at', 'is_test_account', 'is_youth', 'birth_date', 'email', 'phone'],
  groups: ['id', 'name', 'coach_id'],
  athlete_devices: ['id', 'athlete_id', 'app_version', 'os_version', 'last_seen_at', 'revoked_at', 'device_name'],
  client_events: ['id', 'athlete_id', 'kind', 'app_version', 'message', 'route', 'created_at'],
} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let answer: { denied: Response | null; caller: Record<string, unknown> };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => answer }));
let on = true;
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => on }));
let pushRead = true;
vi.mock('@/lib/push', () => ({ pushReach: async (ids: string[]) => (pushRead ? new Map(ids.filter((i) => i === 'ana').map((i) => [i, { devices: 2, iphone: true }])) : null) }));

const { GET } = await import('@/app/api/admin/usage/route');
const { countOf, LIST_MAX } = await import('@/lib/admin/usage');
const as = (over: Record<string, unknown> = {}) => { answer = { denied: null, caller: { athleteId: 'owner', role: 'runner', roles: ['runner'], isStaff: true, isSuperUser: true, viewingAsBy: null, ...over } }; };
const get = async () => { const r = await GET(new Request('http://x/api/admin/usage?isSuperUser=true')); return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() }; };
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `name-${id}`, role: 'runner', extra_roles: [], group_id: 'p1', status: 'active', approved: true, last_seen_at: ago(0), first_seen_at: ago(200),
  is_test_account: false, is_youth: false, birth_date: '1990-01-01', email: `${id}@example.test`, phone: '0500000000', ...over,
});

beforeEach(() => {
  as(); on = true; pushRead = true; broken = ''; db.log.length = 0;
  db.tables.groups = [{ id: 'p1', name: 'Pack 1', coach_id: COACH_ID }];
  db.tables.athletes = [
    person('ana'), person('ben', { last_seen_at: ago(3), group_id: null }), person('coach', { role: 'coach', extra_roles: ['academy_coach'], last_seen_at: ago(20) }), person('new', { last_seen_at: null, first_seen_at: null }),
    person('young', { birth_date: '2010-01-01' }), person('youth', { is_youth: true }), person('unknown', { birth_date: null }),
    person('tester', { is_test_account: true }), person('gone', { status: 'removed' }), person('waits', { approved: false }), person('other', { coach_id: 'else' }),
  ];
  db.tables.athlete_devices = [
    { id: 'd1', athlete_id: 'ana', app_version: '1.0.9', os_version: '26.0', last_seen_at: ago(9), revoked_at: null, device_name: 'Phone of Ana' },
    { id: 'd2', athlete_id: 'ana', app_version: '1.0.10', os_version: '26.1', last_seen_at: ago(1), revoked_at: null, device_name: 'Phone of Ana' },
    { id: 'd3', athlete_id: 'ben', app_version: '1.0.9', os_version: '26.0', last_seen_at: ago(1), revoked_at: ago(1), device_name: null },
  ];
  db.tables.client_events = [
    { id: 1, athlete_id: 'ben', kind: 'boot', app_version: '2.0.1', message: 'app', route: '/feed', created_at: ago(1) },
    { id: 2, athlete_id: 'ben', kind: 'boot', app_version: '2.0.0', message: 'app', route: '/secret-page', created_at: ago(2) },
    { id: 3, athlete_id: 'ben', kind: 'error', app_version: '2.0.1', message: 'x', route: '/feed', created_at: ago(1) },
    { id: 4, athlete_id: 'ana', kind: 'boot', app_version: '1.9.0', message: 'app', route: '/feed', created_at: ago(40) },
  ];
});

describe('who gets it', () => {
  it.each(['runner', 'coach', 'academy_coach', 'academy_manager', 'admin'])('%s: 403, nothing read', async (role) => {
    as({ role, roles: [role], isSuperUser: false, canApprove: true });
    expect(await get()).toMatchObject({ status: 403, cache: 'private, no-store' });
    expect(db.log).toEqual([]);
  });
  it('viewing as somebody, or no session: refused', async () => {
    as({ viewingAsBy: 'owner' });
    expect((await get()).status).toBe(403);
    answer = { denied: NextResponse.json({}, { status: 401 }), caller: {} };
    expect((await get()).status).toBe(401);
  });
  it('the switch: off by default, admin-only, named only to who manages switches; off = 404, and an admin still gets 403', async () => {
    expect(FEATURES.usage_view.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('usage_view')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('usage_view');
    on = false;
    expect((await get()).status).toBe(404);
    as({ role: 'admin', isSuperUser: false });
    expect((await get()).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('the answer never rests on the device', () => expect(neverPersisted('/api/admin/usage')).toBe(true));
});

describe('what is in it', () => {
  it('the numbers count every member, and no test account, nobody who left or was not let in', async () => {
    const { body } = await get();
    expect(body.totals).toEqual({ members: 7, today: 4, week: 5, month: 6, never: 1 });
    expect(body.byPack).toEqual([{ key: 'p1', name: 'Pack 1', members: 6, today: 4, week: 4, month: 5, never: 1 }, { key: null, name: '', members: 1, today: 0, week: 1, month: 1, never: 0 }]);
    expect(body.byRole.map((r: { key: string; members: number }) => [r.key, r.members])).toEqual([['runner', 6], ['coach', 1]]);
    expect(body.byApp).toEqual([{ key: '1.0.10', members: 1 }, { key: null, members: 6 }]);
    expect(body.byWeb).toEqual([{ key: '2.0.1', members: 1 }, { key: null, members: 6 }]);
  });
  it('by name: only who is known to be 21 or more; the rest are a number', async () => {
    const { body } = await get();
    expect(body.people.map((p: { id: string }) => p.id)).toEqual(['ana', 'ben', 'coach', 'new']);
    expect(body.list).toEqual({ shown: 4, more: 0, notNamed: 3, admins: 0 });
    expect(JSON.stringify(body)).not.toMatch(/young|youth|unknown|tester|gone|waits|name-other/);
  });
  it('a main role of admin: in the numbers, not by name, as on the people screen; admin beside another role is named', async () => {
    db.tables.athletes.push(person('boss', { role: 'admin' }), person('both', { role: 'coach', extra_roles: ['admin'] }), person('kid', { role: 'admin', birth_date: null }));
    const { body } = await get();
    expect(body.people.map((p: { id: string }) => p.id).sort()).toEqual(['ana', 'ben', 'both', 'coach', 'new']);
    expect(body.list).toEqual({ shown: 5, more: 0, notNamed: 3, admins: 2 });
    expect(body.totals.members).toBe(10);
    expect(body.byRole.find((r: { key: string }) => r.key === 'admin').members).toBe(3);
    expect(JSON.stringify(body)).not.toMatch(/name-boss|name-kid/);
  });
  it('one line: the last opening, the last one of the website, pushes', async () => {
    const { body } = await get();
    const of = (id: string) => body.people.find((p: { id: string }) => p.id === id);
    expect(of('ana')).toMatchObject({ webOpenedAt: null, push: true, pack: 'Pack 1', role: 'runner' });
    expect(of('ben')).toMatchObject({ webOpenedAt: db.tables.client_events[0].created_at, push: false, pack: null });
    expect(of('coach').role).toBe('coach');
  });
  it('the build of the app: the last opening decides, before what the phone registered with; not known is null', async () => {
    db.tables.client_events.push(
      { id: 5, athlete_id: 'ana', kind: 'app_open', app_version: '64', message: null, route: null, created_at: ago(2) },
      { id: 6, athlete_id: 'ana', kind: 'app_open', app_version: '57', message: null, route: null, created_at: ago(5) },
      { id: 7, athlete_id: 'coach', kind: 'app_open', app_version: '58', message: null, route: null, created_at: ago(1) });
    const { body } = await get();
    expect(Object.fromEntries(body.people.map((p: { id: string; app: string | null }) => [p.id, p.app]))).toEqual({ ana: '64', ben: null, coach: '58', new: null });
    expect(body.byApp).toEqual([{ key: '64', members: 1 }, { key: '58', members: 1 }, { key: null, members: 5 }]);
  });
  it('exactly these fields: the build of the app, and no page, place, address, phone number or device name by name', async () => {
    const { body } = await get();
    expect(Object.keys(body.people[0]).sort()).toEqual(['app', 'id', 'lastSeenAt', 'name', 'pack', 'push', 'role', 'webOpenedAt']);
    expect(JSON.stringify(body)).not.toMatch(/example\.test|0500000000|Phone of|secret-page|1990/);
    expect(db.log.every((l) => l.op === 'select')).toBe(true);
  });
  it('a cut list says how many are missing', async () => {
    db.tables.athletes = Array.from({ length: LIST_MAX + 3 }, (_, i) => person(`m${i}`));
    const { body } = await get();
    expect(body.people).toHaveLength(LIST_MAX);
    expect(body.list).toEqual({ shown: LIST_MAX, more: 3, notNamed: 0, admins: 0 });
    expect(body.totals.members).toBe(LIST_MAX + 3);
  });
  it.each(['athletes', 'groups', 'athlete_devices', 'client_events', 'push'])('%s not read: an error, never half a picture', async (what) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    if (what === 'push') pushRead = false; else broken = what;
    try { expect(await get()).toMatchObject({ status: 500, body: { code: 'read_failed' } }); } finally { quiet.mockRestore(); }
  });
  it('"today" is the day in Israel', () => {
    const now = new Date('2026-12-28T22:30:00Z'); // 00:30 on the 29th
    expect(countOf([{ last_seen_at: '2026-12-28T21:30:00Z' }, { last_seen_at: '2026-12-28T22:10:00Z' }], now)).toMatchObject({ today: 1, week: 2 });
  });
});
