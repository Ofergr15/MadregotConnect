// Item 99b: who has no data source, who may see it, and the one reminder. FIXTURE data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';
import { PUSH_CATALOG } from '@/lib/notifications/catalog';
import { FEATURES } from '@/lib/features/flags';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'role', 'status', 'approved', 'approved_at', 'created_at', 'coach_id', 'last_seen_at', 'notification_prefs', 'is_youth', 'is_test_account', 'email', 'extra_roles', 'is_super_user', 'availability', 'garmin_auth', 'strava_auth', 'has_garmin', 'has_strava'],
    athlete_devices: ['id', 'athlete_id', 'health_authorized', 'scheduler_authorized', 'revoked_at'],
    app_settings: ['key', 'value', 'updated_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
  },
  unique: { app_settings: [['key']] },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied: caller.isStaff || caller.isSuperUser ? null : new Response('{}', { status: 403 }), caller }),
}));
let devices: string[];
vi.mock('@/lib/push', async (orig) => ({
  ...(await orig<object>()),
  subscriptionsForAthletes: async (ids: string[]) => ids.filter((id) => devices.includes(id)).map((athlete_id) => ({ athlete_id })),
}));
const send = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock('@/lib/notifications/send', async (orig) => ({ ...(await orig<object>()), sendNotification: (...a: unknown[]) => send(...a) }));

const { GET } = await import('@/app/api/admin/no-source/route');
const { runNoSourceNudge, nudgeKey } = await import('@/lib/data-sources/no-source-nudge');
const { connectFailureKey } = await import('@/lib/data-sources/connect-failure');

const NOW = new Date('2026-12-23T09:00:00Z');   // 11:00 in Israel
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const member = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Runner ${id}`, role: 'runner', status: 'active', approved: true, approved_at: ago(48), created_at: ago(60), coach_id: COACH_ID,
  last_seen_at: ago(2), notification_prefs: null, is_youth: false, is_test_account: false, email: `${id}@example.test`, extra_roles: [], is_super_user: false, availability: null,
  garmin_auth: null, strava_auth: null, ...over,
});
const failed = (provider: 'garmin' | 'strava', id: string, code: string, h: number) =>
  ({ key: connectFailureKey(provider, id), value: JSON.stringify({ code, at: ago(h), attempts: 2, alertedAt: ago(h) }), updated_at: ago(h) });
const list = async () => { const r = await GET(new Request('http://x/api/admin/no-source')); return { status: r.status, body: await r.json() }; };
const ids = async () => (await list()).body.members.map((m: { id: string }) => m.id);
const on = () => { db.tables.feature_enablements = [{ feature: 'no_source_nudge', scope_type: 'club', scope_id: '*', enabled: true }]; };
const run = (at = NOW) => runNoSourceNudge(db.client as never, at);
const sentTo = () => send.mock.calls.map((c) => (c[1] as string[])[0]);

beforeEach(() => {
  for (const t of Object.keys(db.tables)) db.tables[t] = [];
  clearYouthCache();
  send.mockClear();
  devices = ['a'];
  caller = { isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'], athleteId: 'me' };
});

describe('GET /api/admin/no-source', () => {
  it('a member with Garmin, Strava or an iPhone that shares is not on it; an iPhone that shares nothing is', async () => {
    db.tables.athletes = [
      member('a'), member('g', { garmin_auth: 'x' }), member('s', { strava_auth: 'x' }), member('h'), member('w'), member('p'), member('old'),
    ];
    db.tables.athlete_devices = [
      { id: '1', athlete_id: 'h', health_authorized: true, scheduler_authorized: false, revoked_at: null },
      { id: '2', athlete_id: 'w', health_authorized: false, scheduler_authorized: true, revoked_at: null },
      { id: '3', athlete_id: 'p', health_authorized: false, scheduler_authorized: false, revoked_at: null },
      { id: '4', athlete_id: 'old', health_authorized: true, scheduler_authorized: true, revoked_at: ago(1) },
    ];
    expect((await ids()).sort()).toEqual(['a', 'old', 'p']);
  });

  it('a failed read answers 500, not an empty list', async () => {
    db.tables.athletes = [member('a')];
    const real = db.client.from;
    const spy = vi.spyOn(db.client as never as { from: (t: string) => unknown }, 'from').mockImplementation((t: string) => (t === 'athlete_devices'
      ? { select: () => ({ in: () => ({ is: async () => ({ data: null, error: { code: '57014' } }) }) }) } : real.call(db.client, t)));
    try { expect((await list()).status).toBe(500); on(); await expect(run()).rejects.toBeTruthy(); } finally { spy.mockRestore(); }
    expect(send).not.toHaveBeenCalled();
  });

  it('staff are not on it and get no reminder, whichever way they are staff', async () => {
    db.tables.athletes = [
      member('coach', { role: 'coach' }), member('acoach', { role: 'academy_coach' }), member('extra', { extra_roles: ['academy_manager'] }),
      member('super', { is_super_user: true }), member('owner', { email: SUPER_USER_EMAIL }), member('a'),
    ];
    caller = { ...caller, role: 'admin', roles: ['admin'] };
    expect(await ids()).toEqual(['a']);
    on();
    devices = ['coach', 'acoach', 'extra', 'super', 'owner', 'a'];
    await run();
    expect(sentTo()).toEqual(['a']);
  });

  it('left, waiting for approval, the club account and test accounts are not on it', async () => {
    db.tables.athletes = [
      member('a'), member('b', { status: 'removed' }), member('c', { status: 'inactive' }), member('d', { approved: false }),
      member('e', { role: 'admin' }), member('f', { is_test_account: true }),
    ];
    expect(await ids()).toEqual(['a']);
  });

  it('an admin gets the latest failed try of either provider, and nothing else about it', async () => {
    caller = { ...caller, role: 'admin', roles: ['admin'] };
    db.tables.athletes = [member('new', { approved_at: ago(1) }), member('a'), member('b')];
    db.tables.app_settings = [failed('garmin', 'a', 'rate_limited', 5), failed('strava', 'a', 'cancelled', 9), failed('garmin', 'b', 'refused', 7)];
    const { body } = await list();
    expect(body.count).toBe(3);
    expect(body.members).toEqual([
      { id: 'a', name: 'Runner a', joinedAt: ago(48), lastAttempt: { provider: 'garmin', at: ago(5), code: 'rate_limited', attempts: 2 } },
      { id: 'b', name: 'Runner b', joinedAt: ago(48), lastAttempt: { provider: 'garmin', at: ago(7), code: 'refused', attempts: 2 } },
      { id: 'new', name: 'Runner new', joinedAt: ago(1), lastAttempt: null },
    ]);
  });

  it('a coach gets the same members without the failed try: no time, no code, no hint in the order, not even a read', async () => {
    db.tables.athletes = [member('new', { approved_at: ago(1) }), member('a')];
    db.tables.app_settings = [failed('garmin', 'a', 'rate_limited', 5)];
    db.log.length = 0;
    for (const role of ['coach', 'academy_coach']) {
      caller = { ...caller, role, roles: [role] };
      const { status, body } = await list();
      expect(status).toBe(200);
      expect(body.members).toEqual([
        { id: 'new', name: 'Runner new', joinedAt: ago(1), lastAttempt: null },
        { id: 'a', name: 'Runner a', joinedAt: ago(48), lastAttempt: null },
      ]);
    }
    expect(db.log.some((q) => q.table === 'app_settings')).toBe(false);
  });

  it('a runner is refused; a youth member is shown to an admin only', async () => {
    db.tables.athletes = [member('a'), member('y', { is_youth: true }), member('u', { role: 'u21' })];
    expect(await ids()).toEqual(['a']);
    caller = { ...caller, role: 'admin', roles: ['admin'] };
    expect((await ids()).sort()).toEqual(['a', 'u', 'y']);
    caller = { isStaff: false, isSuperUser: false, role: 'runner' };
    expect((await list()).status).toBe(403);
  });
});

describe('the one reminder', () => {
  it('ships off, and off sends nothing', async () => {
    expect(FEATURES.no_source_nudge.defaultEnabled).toBe(false);
    db.tables.athletes = [member('a')];
    expect(await run()).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(db.tables.app_settings).toEqual([]);
  });

  it('on: once, ever', async () => {
    on();
    db.tables.athletes = [member('a')];
    expect(await run()).toBe(1);
    expect(await run(new Date(NOW.getTime() + 300_000))).toBe(0);
    expect(await run(new Date(NOW.getTime() + 86_400_000))).toBe(0);
    expect(sentTo()).toEqual(['a']);
    expect(db.tables.app_settings.map((r) => r.key)).toEqual([nudgeKey('a')]);
  });

  it('two ticks at once: one push', async () => {
    on();
    db.tables.athletes = [member('a')];
    await Promise.all([run(), run()]);
    expect(sentTo()).toEqual(['a']);
  });

  it('not before 24 hours, not after 14 days, not to someone who never came in or has a source', async () => {
    on();
    db.tables.athletes = [
      member('early', { approved_at: ago(23) }), member('late', { approved_at: ago(15 * 24) }), member('nodate', { approved_at: null }),
      member('never', { last_seen_at: null }), member('g', { garmin_auth: 'x' }), member('a', { approved_at: ago(24) }),
    ];
    devices = ['early', 'late', 'nodate', 'never', 'g', 'a'];
    await run();
    expect(sentTo()).toEqual(['a']);
  });

  it('paused or injured: nothing; back to active: sent', async () => {
    on();
    db.tables.athletes = [member('a', { availability: 'paused' }), member('b', { availability: 'injured' }), member('c', { availability: 'active' })];
    devices = ['a', 'b', 'c'];
    await run();
    expect(sentTo()).toEqual(['c']);
    db.tables.athletes[0].availability = 'active';
    await run(new Date(NOW.getTime() + 86_400_000));
    expect(sentTo()).toEqual(['c', 'a']);
  });

  it('the test-account read fails: nobody gets anything', async () => {
    on();
    db.tables.athletes = [member('a')];
    const real = db.client.from.bind(db.client);
    const spy = vi.spyOn(db.client as never as { from: (t: string) => unknown }, 'from').mockImplementation((t: string) => {
      const q = real(t) as unknown as { select: (c: string) => unknown };
      if (t !== 'athletes') return q;
      const select = q.select.bind(q);
      q.select = (c: string) => (c === 'id' ? { eq: async () => ({ data: null, error: { code: '57014' } }) } : select(c));
      return q;
    });
    try { await expect(run()).rejects.toBeTruthy(); } finally { spy.mockRestore(); }
    expect(send).not.toHaveBeenCalled();
    expect(db.tables.app_settings).toEqual([]);
  });

  it('never to someone who left, waits for approval, or is youth', async () => {
    on();
    db.tables.athletes = [member('r', { status: 'removed' }), member('p', { approved: false }), member('y', { is_youth: true }), member('u', { role: 'u21' })];
    devices = ['r', 'p', 'y', 'u'];
    expect(await run()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('muted, in quiet hours or without a device: nothing is sent and the reminder is not spent', async () => {
    on();
    db.tables.athletes = [
      member('m', { notification_prefs: { workouts: false } }),
      member('q', { notification_prefs: { quietHours: { enabled: true, from: '10:00', to: '12:00' } } }),
      member('n'),
    ];
    devices = ['m', 'q'];
    expect(await run()).toBe(0);
    expect(db.tables.app_settings).toEqual([]);
    devices.push('n');
    await run(new Date(NOW.getTime() + 86_400_000));
    expect(sentTo()).toEqual(['n']);
  });

  it('the text names no provider and no screen, in either language, and opens the connections', async () => {
    for (const key of ['connectSource.title', 'connectSource.body'] as const) {
      const { he, en } = PUSH_CATALOG[key];
      expect(`${he} ${en}`).not.toMatch(/סטרבה|גרמין|strava|garmin|מסך|screen/i);
    }
    on();
    db.tables.athletes = [member('a')];
    await run();
    expect((send.mock.calls[0][2] as { url: string }).url).toBe('/dashboard/profile?tab=datasource');
  });
});
