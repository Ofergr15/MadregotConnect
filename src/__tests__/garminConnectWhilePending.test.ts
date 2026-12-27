import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Garmin connect while a join request is waiting (owner rule 2026-12-02 / 12-03): the two native
 * sign-in routes take a pending caller's own row, and nothing else changes. The real session, gate,
 * token store and reconnect run over an in-memory database; only Garmin is fake.
 */
const h = vi.hoisted(() => ({ db: null as unknown, created: 0, email: 'n@example.com', sync: vi.fn() }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { email: h.email } }, error: null }) } }),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<any>()), after: (fn: () => unknown) => { void fn(); } }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/encryption', () => ({ encrypt: () => 'ENC', decrypt: () => ({}) }));
vi.mock('@/lib/garmin/auth-mfa', () => ({ exchangeTicketForTokens: async () => ({ oauth1: 'T' }), garminLogin: vi.fn(), garminVerifyMfa: vi.fn() }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout() { h.created += 1; return `g${h.created}`; }
    async scheduleWorkout() {}
    async deleteWorkout() {}
    async verifyWorkoutOnAccount() {}
  },
}));
vi.mock('@/lib/garmin/converter', () => ({ convertToGarminWorkout: () => ({}) }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));
// The rest is the real module: a reconnect asks it who is a youth, and a missing name there reads as "nothing sent".
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), youthPlanReader: async () => false }));
vi.mock('@/app/api/garmin/sync-activities/route', () => ({ runSyncRequest: h.sync }));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';

import { clearSessionCache } from '@/lib/auth-session';
import { COACH_ID } from '@/lib/constants';
import { VIEW_AS_HEADER } from '@/lib/auth/view-as';
import { storeGarminAuth } from '@/lib/garmin/store-auth';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { GET as sso } from '@/app/api/me/data-sources/garmin/sso/route';
import { POST as ticket } from '@/app/api/me/data-sources/garmin/ticket/route';
import { POST as password } from '@/app/api/me/data-sources/garmin/password/route';
import { POST as syncNow } from '@/app/api/me/data-sources/sync/route';

const ID = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';

function setup(row: Record<string, unknown> | null, requests: Array<Record<string, unknown>> = []) {
  const d = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'role', 'group_id', 'status', 'strava_athlete_id', 'approved', 'is_super_user', 'is_approver', 'is_core_runner', 'extra_roles',
        'created_at', 'garmin_auth', 'strava_auth', 'data_source', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at',
        'garmin_connected_at', 'garmin_connected_via', 'strava_connected_at', 'garmin_authed_at', 'onboarding_status', 'is_academy'],
      coaches: ['id', 'name', 'role', 'email'],
      signup_requests: ['id', 'athlete_id', 'email', 'status', 'created_at'],
      groups: ['id', 'coach_id', 'pace_profile'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'status', 'created_at'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'garmin_workout_id', 'status', 'error_message', 'created_at', 'workout_key'],
    },
    defaults: { workout_deliveries: () => ({ created_at: new Date().toISOString() }) },
  });
  if (row) d.tables.athletes.push({ id: ID, name: 'New', email: 'n@example.com', role: 'runner', is_academy: false, ...row });
  d.tables.signup_requests.push(...requests);
  const week = getDisplayWeekStart(new Date());
  d.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, week_start_date: week, athlete_id: null, status: 'pushed',
    parsed_workouts: { workouts: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }] })) } });
  d.tables.workout_deliveries.push({ id: 'other', plan_id: 'p1', athlete_id: 'member', workout_date: week, status: 'success' });
  h.db = d.client;
  return d;
}

let seq = 0;
function request(path: string, init: { method?: string; body?: unknown; viewAs?: string } = {}) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  return new Request(`https://madregot.app/api/me/data-sources/${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer h.${payload}.sig-${seq++}`, ...(init.viewAs ? { [VIEW_AS_HEADER]: init.viewAs } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
}
const callSso = (viewAs?: string) => sso(request('garmin/sso?return=garmin', { viewAs }));
const callTicket = () => ticket(request('garmin/ticket', { method: 'POST', body: { ticket: 'ST-12345678-abc' } }));

const PENDING = { status: 'invited', approved: false };
const ACTIVE = { status: 'active', approved: true };

beforeEach(() => {
  clearSessionCache();
  h.created = 0; h.email = 'n@example.com'; h.sync.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

async function refused(res: Response) {
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: 'Account is not active', code: 'account_not_active' });
}

describe('a pending member connects their own Garmin', () => {
  it.each([
    ['invited', PENDING, [{ id: 'r', athlete_id: ID, email: 'n@example.com', status: 'pending' }]],
    ['active but not approved', { status: 'active', approved: false }, []],
  ])('%s: sign-in opens, the credential is kept, and no workout is sent', async (_n, row, requests) => {
    const d = setup(row, requests);
    const open = await callSso();
    expect(open.status).toBe(200);
    expect((await open.json()).callbackScheme).toBe('madregot');

    const res = await callTicket();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, watchResent: 0 });
    expect(d.tables.athletes[0]).toMatchObject({ garmin_auth: 'ENC', approved: false, status: row.status });
    expect(h.created).toBe(0);
    expect(d.tables.workout_deliveries.filter((r) => r.athlete_id === ID)).toEqual([]);
  });

  it('on the web path too: connected, nothing sent', async () => {
    const d = setup(PENDING);
    const saved = await storeGarminAuth(new Request('https://x/api/garmin/ticket-auth'), d.client as never, { athleteId: ID }, { email: 'sso-login', tokens: {} });
    expect(saved).toEqual({ ok: true, watchResent: 0 });
    expect(d.tables.athletes[0].garmin_auth).toBe('ENC');
    expect(h.created).toBe(0);
  });

  it('stays refused on the other data-sources routes', async () => {
    setup(PENDING);
    expect((await password(request('garmin/password', { method: 'POST', body: { email: 'a@b.c', password: 'x' } }))).status).toBe(403);
    expect((await syncNow(request('sync', { method: 'POST', body: {} }))).status).toBe(403);
  });
});

describe('an approved member is as before', () => {
  it('a reconnect still gets the waiting week, native and web', async () => {
    const d = setup(ACTIVE);
    expect((await callSso()).status).toBe(200);
    expect((await (await callTicket()).json()).watchResent).toBeGreaterThan(0);
    expect(h.created).toBeGreaterThan(0);

    const web = setup(ACTIVE);
    h.created = 0;
    const saved = await storeGarminAuth(new Request('https://x/api/garmin/ticket-auth'), web.client as never, { athleteId: ID }, { email: 'sso-login', tokens: {} });
    expect(saved.ok && saved.watchResent).toBeGreaterThan(0);
    expect(d.tables.athletes[0].garmin_auth).toBe('ENC');
  });

  it('an old declined request does not matter once they are in', async () => {
    setup(ACTIVE, [{ id: 'r', athlete_id: ID, email: 'n@example.com', status: 'rejected' }]);
    expect((await callSso()).status).toBe(200);
  });
});

describe('everybody else is refused, on both routes, and nothing is stored', () => {
  it.each([
    ['declined, by athlete id', PENDING, [{ id: 'r', athlete_id: ID, email: 'x@example.com', status: 'rejected' }]],
    ['declined, by the address the form left', PENDING, [{ id: 'r', athlete_id: null, email: 'n@example.com', status: 'rejected' }]],
    ['removed before approval', { status: 'removed', approved: false }, []],
    ['removed after approval', { status: 'removed', approved: true }, []],
    ['access revoked', { status: 'inactive', approved: true }, []],
    ['approved but not finished joining', { status: 'invited', approved: true }, []],
    ['unknown approval', { status: 'invited', approved: null }, []],
  ])('%s', async (_n, row, requests) => {
    const d = setup(row, requests);
    await refused(await callSso());
    await refused(await callTicket());
    expect(d.tables.athletes[0].garmin_auth ?? null).toBeNull();
  });

  it('an anonymised account reached through its Strava sign-in', async () => {
    h.email = 'strava_77@strava.madregot.local';
    setup({ ...PENDING, email: `deleted+${ID}@invalid`, strava_athlete_id: 77 });
    await refused(await callSso());
  });

  it('a staff login with no athlete row', async () => {
    const d = setup(null);
    d.tables.coaches.push({ id: 'c1', name: 'C', role: 'coach', email: 'n@example.com' });
    const res = await callSso();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'This account has no athlete profile', code: 'forbidden' });
  });

  it('a join request that cannot be read: 503, nothing stored', async () => {
    const d = setup(PENDING);
    h.db = { ...(d.client as any), from: (t: string) => {
      if (t === 'signup_requests') throw new Error('network');
      return (d.client as any).from(t);
    } };
    expect((await callSso()).status).toBe(503);
    expect((await callTicket()).status).toBe(503);
    expect(d.tables.athletes[0].garmin_auth ?? null).toBeNull();
  });

  it('an admin viewing as a pending or an active member', async () => {
    for (const row of [PENDING, ACTIVE]) {
      clearSessionCache();
      const d = setup(row);
      d.tables.athletes.push({ id: ADMIN, name: 'Admin', email: 'admin@example.com', role: 'admin', status: 'active', approved: true });
      h.email = 'admin@example.com';
      const res = await callSso(ID);
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('view_as_read_only');
    }
  });
});

describe('declined before: the newest request decides', () => {
  const OLD = '2026-11-01T00:00:00Z', NEW = '2026-12-01T00:00:00Z';
  const no = (over: object = {}) => ({ id: 'no', athlete_id: ID, email: 'n@example.com', status: 'rejected', created_at: OLD, ...over });
  const open = (over: object = {}) => ({ id: 'open', athlete_id: ID, email: 'n@example.com', status: 'pending', created_at: NEW, ...over });

  it.each([
    ['both by the account', no(), open()],
    ['the new one by the address of the public form', no(), open({ athlete_id: null })],
    ['the old one by the address', no({ athlete_id: null }), open({ email: 'x@example.com' })],
  ])('an old "no" and a newer request that waits (%s): both routes take them', async (_n, ...requests) => {
    const d = setup(PENDING, requests);
    expect((await callSso()).status).toBe(200);
    expect((await callTicket()).status).toBe(200);
    expect(d.tables.athletes[0].garmin_auth).toBe('ENC');
  });

  it.each([
    ['only a "no"', PENDING, [no()]],
    ['the newer request was declined too', PENDING, [no(), open({ status: 'rejected' })]],
    ['a request still open from before the "no"', PENDING, [open({ created_at: OLD }), no({ created_at: NEW })]],
    ["somebody else's waiting request", PENDING, [no(), open({ athlete_id: ADMIN, email: 'x@example.com' })]],
    ['removed, with a request that waits', { status: 'removed', approved: false }, [no(), open()]],
    ['inactive, with a request that waits', { status: 'inactive', approved: false }, [no(), open()]],
  ])('%s: refused', async (_n, row, requests) => {
    const d = setup(row, requests);
    await refused(await callSso());
    await refused(await callTicket());
    expect(d.tables.athletes[0].garmin_auth ?? null).toBeNull();
  });

  it('the waiting request cannot be read: 503, not "declined" and not let through', async () => {
    const d = setup(PENDING, [no(), open()]);
    h.db = { ...(d.client as any), from: (t: string) => {
      const q = (d.client as any).from(t);
      if (t !== 'signup_requests') return q;
      const broken: any = { eq: () => broken, in: () => broken, order: () => broken, limit: async () => ({ data: null, error: { code: 'XX' } }) };
      const select = q.select.bind(q);
      q.select = (...a: unknown[]) => {
        const sel = select(...a); const wasEq = sel.eq.bind(sel);
        sel.eq = (c: string, v: unknown) => (c === 'status' && v === 'pending' ? broken : wasEq(c, v));
        return sel;
      };
      return q;
    } };
    expect((await callSso()).status).toBe(503);
  });
});
