/**
 * S93: the other places that counted only push_subscriptions, so somebody with just the iPhone
 * app was asked to turn notifications on, or shown to staff without them. Real routes and real
 * lib/push on fixture tables whose filters work; made-up data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  fail: '' as string, code: '57014', me: 'iphone', apns: true, mails: [] as unknown[],
}));

vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => (h.apns ? { host: 'h' } : null) }));
vi.mock('@/lib/supabase/server', () => {
  const from = (table: string) => {
    const keep: Array<(r: Row) => boolean> = [];
    let one = false; let head = false; let range: [number, number] | null = null; let write = false;
    const q: Record<string, unknown> = {};
    for (const m of ['or', 'gte', 'gt', 'lte', 'order', 'limit', 'neq', 'contains', 'like', 'ilike', 'lt', 'filter', 'match', 'returns']) q[m] = () => q;
    for (const m of ['insert', 'upsert', 'update', 'delete']) q[m] = () => { write = true; return q; };
    q.select = (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return q; };
    q.eq = (c: string, v: unknown) => { if (c === 'id' || c === 'athlete_id' || c === 'key') keep.push((r) => r[c] === v); return q; };
    q.in = (c: string, v: unknown[]) => { if (c === 'id' || c === 'athlete_id') keep.push((r) => v.includes(r[c])); return q; };
    q.is = (c: string, v: unknown) => { keep.push((r) => (r[c] ?? null) === v); return q; };
    q.not = (c: string) => { keep.push((r) => r[c] != null); return q; };
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.maybeSingle = () => { one = true; return q; };
    q.single = q.maybeSingle;
    q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      if (h.fail === table) return Promise.resolve({ data: null, count: null, error: { code: h.code, message: 'no' } }).then(ok, bad);
      let rows = write ? [] : (h.tables[table] ?? []).filter((r) => keep.every((k) => k(r)));
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return Promise.resolve({ data: head ? null : one ? rows[0] ?? null : rows, count, error: null }).then(ok, bad);
    };
    return q;
  };
  return { createServerClient: () => ({ from, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } } }) };
});
const staff = { role: 'admin', roles: ['admin'], isSuperUser: true, isStaff: true, canApprove: true, athleteId: 'boss', email: 'b@x.test' };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied: null, caller: staff }),
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.me === 'boss' ? staff : { ...staff, role: 'runner', roles: ['runner'], isSuperUser: false, isStaff: false, canApprove: false, athleteId: h.me } }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: h.me, role: 'runner', email: 'm@x.test' } }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/email', async (orig) => ({ ...(await orig<object>()), notifyEntryNudge: async (m: unknown) => { h.mails.push(m); return { ok: true }; } }));

import { createServerClient } from '@/lib/supabase/server';
import { iphoneSignIns, pushReach } from '@/lib/push';
import { athletesWithPush } from '@/lib/cron/tick-batch';
import { nudgeOne } from '@/lib/admin/entry-nudge';

const T = (c: string) => c.repeat(64);
const old = '2026-10-20T08:00:00.000Z';
const IDS = ['web', 'iphone', 'revoked', 'notoken', 'none', 'invited'];
const web = (athlete_id: string) => ({ id: `sub-${athlete_id}`, endpoint: `https://push.test/${athlete_id}`, p256dh: 'pkey', auth: 'akey', athlete_id, created_at: old });
const ios = (athlete_id: string, apns_token: string | null, revoked_at: string | null = null) => ({ id: `dev-${athlete_id}`, athlete_id, apns_token, revoked_at, created_at: old });
const secret = /[ac]{64}|dev-|sub-|push\.test|pkey|akey/;

beforeEach(() => {
  h.fail = ''; h.code = '57014'; h.me = 'iphone'; h.apns = true; h.mails = [];
  h.tables = {
    athletes: IDS.map((id) => ({ id, name: id, email: `${id}@x.test`, role: 'runner', status: id === 'invited' ? 'invited' : 'active', approved: true, created_at: '2099-01-01T00:00:00Z', last_seen_at: old, first_seen_at: old })),
    push_subscriptions: [web('web'), web('invited')],
    athlete_devices: [ios('iphone', T('a')), ios('revoked', T('c'), old), ios('notoken', null)],
    app_settings: [],
  };
});

const setup = async (me: string) => { h.me = me; return (await (await import('@/app/api/setup/route')).GET(new Request('http://x/api/setup'))).json(); };
const onboarding = async (me: string) => { h.me = me; return (await import('@/app/api/onboarding/route')).GET(new Request('http://x/api/onboarding')); };

describe('what a member is asked to do', () => {
  it.each([['web', true], ['iphone', true], ['invited', true], ['revoked', false], ['notoken', false], ['none', false]] as const)('setup steps, %s: %s', async (me, on) => {
    expect(await setup(me)).toMatchObject({ applicable: true, push: on });
  });
  it.each([['web', true], ['iphone', true], ['revoked', false], ['none', false]] as const)('the checklist, %s: %s', async (me, on) => {
    const body = await (await onboarding(me)).json();
    expect(body.tasks.find((t: { key: string }) => t.key === 'notifications').done).toBe(on);
    expect(JSON.stringify(body)).not.toMatch(secret);
  });
  it.each(['push_subscriptions', 'athlete_devices'])('%s not read: nobody is told to turn notifications on', async (table) => {
    h.fail = table;
    expect(await setup('iphone')).toEqual({ applicable: false });
    expect((await onboarding('iphone')).status).toBe(500);
  });
  it('a database without the devices table has no iPhones, and nothing fails', async () => {
    h.fail = 'athlete_devices'; h.code = '42P01';
    expect(await setup('web')).toMatchObject({ applicable: true, push: true });
    expect(await setup('none')).toMatchObject({ applicable: true, push: false });
  });
});

describe('what staff see', () => {
  it('the way in: a yes for a browser or an iPhone', async () => {
    h.me = 'boss';
    const text = await (await (await import('@/app/api/admin/entry-queue/route')).GET(new Request('http://x/api/admin/entry-queue'))).text();
    const members = JSON.parse(text).members as Array<{ id: string; hasPush: boolean }>;
    expect(Object.fromEntries(members.map((m) => [m.id, m.hasPush]))).toEqual({ web: true, iphone: true, invited: true, revoked: false, notoken: false, none: false });
    expect(text).not.toMatch(secret);
  });
  it('alerts: the devices a send reaches, so not somebody who is not active', async () => {
    h.me = 'boss';
    const text = await (await (await import('@/app/api/admin/notifications/route')).GET(new Request('http://x/api/admin/notifications'))).text();
    const counts = new Map<string, number>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') { const o = v as Row; if (typeof o.devices === 'number') counts.set(String(o.id), o.devices); Object.values(o).forEach(walk); }
    };
    walk(JSON.parse(text));
    expect(Object.fromEntries(counts)).toEqual({ web: 1, iphone: 1, revoked: 0, notoken: 0, none: 0, invited: 0 });
    expect(text).not.toMatch(secret);
  });
  // The mail is only for somebody who never got in.
  const never = () => h.tables.athletes.forEach((a) => { a.last_seen_at = null; });
  it('a reminder to somebody whose iPhone is signed out goes by mail', async () => {
    // A phone that took the push, and one that did not: entryQueueNudge.test.ts.
    never();
    expect(await nudgeOne(createServerClient(), { athleteId: 'boss' }, 'revoked')).toMatchObject({ reachable: false, emailed: true });
  });
  it.each(['a browser', 'only the iPhone app'])('not active yet, with %s: the push skips them, so the mail goes', async (what) => {
    never();
    if (what !== 'a browser') { h.tables.push_subscriptions = [web('web')]; h.tables.athlete_devices.push(ios('invited', T('a'))); }
    expect(await nudgeOne(createServerClient(), { athleteId: 'boss' }, 'invited')).toMatchObject({ reachable: false, emailed: true });
    expect(h.mails).toHaveLength(1);
    expect(JSON.stringify(h.mails)).not.toMatch(secret);
  });
  it('the joiners timeline gets the iPhone sign-in', async () => {
    expect(await iphoneSignIns(IDS)).toMatchObject([{ athlete_id: 'iphone', created_at: old }]);
    h.apns = false;
    expect(await iphoneSignIns(IDS)).toEqual([]);
  });
});

describe('"notifications stopped" and the test button (NG-05, NG-11)', () => {
  const health = async (me: string) => { h.me = me; return (await (await import('@/app/api/push/health/route')).GET(new Request(`http://x/api/push/health?athleteId=${me}`))).json(); };
  beforeEach(() => { h.tables.scheduled_notifications = [{ id: 'n1' }]; });
  it('a silent browser is said to have stopped; not beside the iPhone app, and not when the phones were not read', async () => {
    expect(await health('web')).toMatchObject({ dead: true, devices: 1 });
    h.tables.athlete_devices.push(ios('web', T('b')));
    expect(await health('web')).toMatchObject({ dead: false, devices: 1 });
    h.tables.athlete_devices = []; h.fail = 'athlete_devices';
    expect(await health('web')).toMatchObject({ dead: false });
  });
  it('the test says how many of the devices are the iPhone app', async () => {
    const test = async (me: string) => { h.me = me; return (await (await import('@/app/api/push/test/route')).POST(new Request('http://x/api/push/test', { method: 'POST', body: JSON.stringify({ athleteId: me }) }))).json(); };
    expect(await test('none')).toEqual({ sent: 0, total: 0, confirmed: 0, iphones: 0 });
    expect(await test('web')).toMatchObject({ total: 1, iphones: 0 });
    expect(await test('iphone')).toMatchObject({ total: 1, iphones: 1 });
  }, 30_000);
});

describe('two questions, one choice of devices', () => {
  it('a send reaches active members; "turned on" also counts those not active yet', async () => {
    expect([...(await pushReach(IDS))!.keys()].sort()).toEqual(['iphone', 'web']);
    expect([...(await pushReach(IDS, { anyStatus: true }))!.keys()].sort()).toEqual(['invited', 'iphone', 'web']);
  });
});

describe('the setup snapshot: iPhone-only members wait for the owner', () => {
  const db = () => createServerClient();
  it('off by default: exactly who it was', async () => {
    expect([...await athletesWithPush(db(), IDS)].sort()).toEqual(['invited', 'web']);
  });
  it('on: the members a send reaches; an unread answer falls back to the old one', async () => {
    expect([...await athletesWithPush(db(), IDS, { iphone: true })].sort()).toEqual(['iphone', 'web']);
    h.fail = 'athlete_devices';
    expect([...await athletesWithPush(db(), IDS, { iphone: true })].sort()).toEqual(['invited', 'web']);
  });
  it('the tick turns it on only for exactly "on" in its own row', async () => {
    const seen: unknown[] = [];
    vi.resetModules();
    vi.doMock('@/lib/cron/tick-batch', async (orig) => ({ ...(await orig<object>()), athletesWithPush: async (_d: unknown, _i: unknown, o: unknown) => { seen.push(o); return new Set(); } }));
    vi.doMock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
    vi.doMock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
    for (const m of ['info', 'error', 'log', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
    delete process.env.CRON_SECRET;
    h.tables.athletes.forEach((a) => { a.first_seen_at = new Date(Date.now() - 20 * 60_000).toISOString(); });
    const { GET } = await import('@/app/api/cron/tick/route');
    for (const rows of [[], [{ key: 'setup_snapshot', value: 'on' }], [{ key: 'setup_snapshot_iphone', value: 'yes' }], [{ key: 'setup_snapshot_iphone', value: 'on' }]]) {
      h.tables.app_settings = rows;
      await GET(new Request('http://localhost/api/cron/tick'));
    }
    expect(seen).toEqual([{ iphone: false }, { iphone: false }, { iphone: false }, { iphone: true }]);
    vi.restoreAllMocks();
  }, 60_000);
});
