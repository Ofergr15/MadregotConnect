import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createMemoryDb } from './helpers/memory-db';

/** Row 99: a coach closes one question of "לא טופל" without writing an answer (`ask_coach_close`, off by default). */

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => {
    const c = caller();
    return c.isStaff ? { denied: null, caller: c } : { denied: Response.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }), caller: c };
  },
}));
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: (c: { role: string }) => c.role === 'academy_manager' }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ traineeIdsOfCoach: async () => ['t-one'], coachIdsForWrite: async () => ['coach-1'] }));
let on: string[] = [];
let switchDown = false;
const rowsOf = (feature: string) => (on.includes(feature) ? [{ feature, scope_type: 'club', scope_id: '*', enabled: true }] : []);
vi.mock('@/lib/features/server', () => ({
  enablementRows: async (feature: string) => rowsOf(feature),
  readEnablementRows: async (features: string[]) => (switchDown ? { rows: [], failed: true } : { rows: features.flatMap(rowsOf), failed: false }),
}));
const pushed: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { athleteId: string }) => { pushed.push(o.athleteId); return { subscriptions: 1, delivered: 1 }; } }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), COACH_ID: 'club' }));

// 20:00 in Israel, inside the hours of the reminder.
const NOW = Date.parse('2026-12-12T18:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const msg = (user: string, at: string) => ({ user: { id: user }, created_at: at, text: 'x' });
let channels: Record<string, unknown[]> = {};
let streamDown = false;
vi.mock('@/lib/academy/thread', async (orig) => ({ ...(await orig<typeof import('@/lib/academy/thread')>()), academyChannelId: (id: string) => `academy-${id}` }));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: { $in: string[] } }) => {
      if (streamDown) throw new Error('down');
      return f.id.$in.filter((id) => channels[id]).map((id) => ({ id, state: { messages: channels[id] } }));
    },
  }),
}));
let db: ReturnType<typeof createMemoryDb>;
let settingsDown = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/academy/threads/unhandled/route');
const { POST } = await import('@/app/api/academy/threads/unhandled/close/route');
const { loadUnhandled, runAskCoachLeaderReminders } = await import('@/lib/academy/ask-coach-unhandled-server');
const { closedKey, isClosed } = await import('@/lib/academy/ask-coach-unhandled');
const { FEATURES } = await import('@/lib/features/flags');

const URL_ = 'http://x/api/academy/threads/unhandled';
const list = async () => (await GET(new Request(URL_))).json() as Promise<{ rows: Array<{ athleteId: string; askedAt: string }>; count: number; mayClose?: boolean }>;
const who = async () => (await list()).rows.map((r) => r.athleteId).sort();
const close = async (body: unknown) => {
  const r = await POST(new Request(`${URL_}/close`, { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
const as = (role: string, more = {}) => caller.mockReturnValue({ athleteId: 'me', isStaff: role !== 'runner', isSuperUser: false, role, ...more });
const remind = () => {
  const fired = new Set<string>();
  return runAskCoachLeaderReminders(db.client as unknown as SupabaseClient, new Date(NOW), {
    already: async (t: string) => fired.has(t),
    claimFired: async (t: string) => { fired.add(t); return true; },
    releaseFired: async (t: string) => { fired.delete(t); },
    markFired: async (t: string) => { fired.add(t); },
  });
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  on = ['ask_coach_unhandled', 'ask_coach_close']; pushed.length = 0; streamDown = false; settingsDown = false; switchDown = false;
  as('academy_manager');
  channels = { 'academy-t-one': [msg('t-one', ago(14))], 'academy-t-two': [msg('t-two', ago(20))] };
  db = createMemoryDb({
    schema: { app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'name', 'is_academy', 'approved', 'status', 'group_id', 'coach_id', 'role', 'extra_roles', 'is_super_user'], cron_fired: ['tag'] },
    unique: { app_settings: [['key']] },
    fail: (q) => (settingsDown && q.table === 'app_settings' && q.op === 'select' ? { code: '57014', message: 'timeout' } : null),
  });
  for (const id of ['t-one', 't-two']) db.tables.athletes.push({ id, name: id, is_academy: true, approved: true, status: 'active', group_id: null, coach_id: 'club' });
  db.tables.athletes.push({ id: 'coach-1', name: 'coach-1', role: 'academy_coach', approved: true, status: 'active', coach_id: 'club' });
});

describe('closing a question without an answer', () => {
  it('takes that question off the list, and only that one', async () => {
    expect(await who()).toEqual(['t-one', 't-two']);
    expect(await close({ athleteId: 't-one', askedAt: ago(14) })).toEqual({ status: 200, body: { closed: true, athleteId: 't-one', askedAt: ago(14) } });
    expect(await who()).toEqual(['t-two']);
    expect((await list()).count).toBe(1);
    expect(db.tables.app_settings).toEqual([expect.objectContaining({ key: closedKey('t-one'), value: ago(14) })]);
    expect((await close({ athleteId: 't-one', askedAt: ago(14) })).status).toBe(200); // pressed twice
    expect(pushed).toEqual([]);
  });

  it('the trainee\'s next message is in the list again', async () => {
    await close({ athleteId: 't-one', askedAt: ago(14) });
    channels['academy-t-one'].push(msg('t-one', ago(1)));
    expect(await who()).toEqual(['t-one', 't-two']);
  });

  it('nobody is reminded of a closed question', async () => {
    delete channels['academy-t-two'];
    expect(await remind()).toBe(1);
    await close({ athleteId: 't-one', askedAt: ago(14) });
    expect(await remind()).toBe(0);
  });

  it('what was closed could not be read: every question is in the list, and nobody is reminded this time', async () => {
    await close({ athleteId: 't-one', askedAt: ago(14) });
    settingsDown = true;
    expect(await who()).toEqual(['t-one', 't-two']);
    expect((await loadUnhandled(db.client as unknown as SupabaseClient, { nowMs: NOW })).closedUnread).toBe(true);
    expect(await remind()).toBe(0);
  });

  it('the switch could not be read: that is not "off". Every question is in the list, nobody is reminded, nothing is closed', async () => {
    await close({ athleteId: 't-one', askedAt: ago(14) });
    switchDown = true;
    expect(await who()).toEqual(['t-one', 't-two']);
    expect((await list()).mayClose).toBeUndefined();
    expect((await loadUnhandled(db.client as unknown as SupabaseClient, { nowMs: NOW })).closedUnread).toBe(true);
    expect(await remind()).toBe(0);
    expect(await close({ athleteId: 't-two', askedAt: ago(20) })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(db.tables.app_settings).toHaveLength(1);
  });

  it('a question the coach has not seen is not closed', async () => {
    channels['academy-t-one'].push(msg('t-one', ago(1)));
    expect(await close({ athleteId: 't-one', askedAt: ago(14) })).toMatchObject({ status: 409, body: { code: 'newer_question' } });
    channels['academy-t-one'].push(msg('coach-1', ago(0)));
    expect(await close({ athleteId: 't-one', askedAt: ago(1) })).toMatchObject({ status: 409, body: { code: 'not_waiting' } });
    streamDown = true;
    expect(await close({ athleteId: 't-one', askedAt: ago(1) })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(db.tables.app_settings).toEqual([]);
  });

  it('a coach closes their own trainee\'s only; a runner and a viewer-as nobody\'s', async () => {
    as('academy_coach');
    expect(await close({ athleteId: 't-two', askedAt: ago(20) })).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
    as('runner');
    expect((await close({ athleteId: 't-one', askedAt: ago(14) })).status).toBe(403);
    as('academy_manager', { viewingAsBy: 'owner' });
    expect(await close({ athleteId: 't-one', askedAt: ago(14) })).toMatchObject({ status: 403, body: { code: 'view_as' } });
    expect((await list()).mayClose).toBeUndefined();
    expect(db.tables.app_settings).toEqual([]);
    as('academy_coach');
    expect((await close({ athleteId: 't-one', askedAt: ago(14) })).status).toBe(200);
  });

  it.each([null, {}, { athleteId: 't-one' }, { athleteId: 't-one', askedAt: 'yesterday' }, { athleteId: 5, askedAt: ago(14) }])('a body like %j → 400', async (body) => {
    expect(await close(body)).toMatchObject({ status: 400, body: { code: 'bad_request' } });
  });
});

describe('the switch', () => {
  it('is off by default', () => { expect(FEATURES.ask_coach_close.defaultEnabled).toBe(false); });

  it('off: 404, not offered, nothing read, and what was closed is in the list again', async () => {
    expect((await list()).mayClose).toBe(true);
    await close({ athleteId: 't-one', askedAt: ago(14) });
    on = ['ask_coach_unhandled'];
    expect(await close({ athleteId: 't-two', askedAt: ago(20) })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    const l = await list();
    expect(l.mayClose).toBeUndefined();
    expect(l.count).toBe(2);
    on = ['ask_coach_close'];
    expect((await close({ athleteId: 't-one', askedAt: ago(14) })).status).toBe(404);
  });

  it('one moment written in two ways is the same question; nothing stored closes nothing', () => {
    expect(isClosed({ askedAt: '2026-12-12T18:00:00.000Z' }, '2026-12-12T18:00:00Z')).toBe(true);
    for (const v of [null, undefined, '', 'x']) expect(isClosed({ askedAt: '2026-12-12T18:00:00Z' }, v)).toBe(false);
    expect(isClosed({ askedAt: 'x' }, 'x')).toBe(false);
  });
});
