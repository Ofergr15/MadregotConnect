// `delete_sent_refused`: off (the default) every delete is as it always was; on, a week on a watch, a Podium round or order after
// "sent" and a challenge's badge stay, and the answer says why. The real routes on a db in memory. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLUB_SCOPE_ID, FEATURES, isAdminOnlyFeature } from '@/lib/features/flags';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
/** Tables whose reads fail. */
let unread: string[] = [];
const broken = () => {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'limit', 'maybeSingle', 'delete', 'not', 'is']) b[m] = () => b;
  b.then = (ok: (v: unknown) => unknown) => ok({ data: null, error: { code: '57014', message: 'timeout' } });
  return b;
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => (unread.includes(t) ? broken() : db.client.from(t)) }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 's', isStaff: true, role: 'admin', roles: ['admin'], isSuperUser: false } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 's', role: 'admin', roles: ['admin'], isSuperUser: false } }) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const plans = await import('@/app/api/plans/route');
const podium = await import('@/app/api/admin/podium/route');
const order = await import('@/app/api/admin/podium/orders/[id]/route');
const badge = await import('@/app/api/admin/badges/[id]/route');

const turn = (enabled: boolean, scope_type = 'club', scope_id: string = CLUB_SCOPE_ID) => { db.tables.feature_enablements = [{ feature: 'delete_sent_refused', scope_type, scope_id, enabled }]; };
const req = (method: string, body: object) => new Request('http://x/api', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const week = (id: string) => plans.DELETE(req('DELETE', { plan_id: id }) as never);
const round = (id: string) => podium.POST(req('POST', { action: 'delete', id }));
const oneOrder = (id: string) => order.DELETE(req('DELETE', {}), at(id));
const oneBadge = (id: string) => badge.DELETE(req('DELETE', {}), at(id));
const ids = (t: string) => db.tables[t].map((r) => r.id);
const said = async (r: Response) => { const j = await r.json() as { code?: string; message?: string }; return [r.status, j.code, /^[א-ת]/.test(j.message ?? '')]; };

beforeEach(() => {
  unread = [];
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      weekly_plans: ['id', 'athlete_id'], workout_deliveries: ['id', 'plan_id', 'status'],
      podium_rounds: ['id', 'sent_at', 'received_at'], podium_orders: ['id', 'round_id', 'delivered_at'],
      badges: ['id'], athlete_badges: ['id', 'badge_id'], challenges: ['id', 'badge_id'],
    },
  });
  db.tables.weekly_plans.push({ id: 'sent', athlete_id: null }, { id: 'failed', athlete_id: null });
  db.tables.workout_deliveries.push({ id: 'd1', plan_id: 'sent', status: 'success' }, { id: 'd2', plan_id: 'failed', status: 'failed' });
  db.tables.podium_rounds.push({ id: 'gone', sent_at: '2026-12-01T00:00:00Z' }, { id: 'open', sent_at: null });
  db.tables.podium_orders.push({ id: 'o-gone', round_id: 'gone' }, { id: 'o-open', round_id: 'open' });
  db.tables.badges.push({ id: 'plain' }, { id: 'of-challenge' });
  db.tables.challenges.push({ id: 'c', badge_id: 'of-challenge' });
});

it('is off by default, one rule for the club, and an admin only switches it', () => {
  expect(FEATURES.delete_sent_refused.defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature('delete_sent_refused')).toBe(true);
});

describe.each([
  ['no row', () => {}],
  ['a row for one person only', () => turn(true, 'athlete', 's')],
  ['the switch not read', () => { turn(true); unread = ['feature_enablements']; }],
])('off (%s)', (_n, set) => {
  it('everything is deleted as before', async () => {
    set();
    for (const r of [await week('sent'), await round('gone'), await oneOrder('o-gone'), await oneBadge('of-challenge')]) expect(r.status).toBe(200);
    expect([ids('weekly_plans'), ids('podium_rounds'), ids('podium_orders'), ids('badges')]).toEqual([['failed'], ['open'], ['o-open'], ['plain']]);
  });
});

describe('on', () => {
  beforeEach(() => turn(true));

  it('what already left stays, with a code and a sentence', async () => {
    expect(await said(await week('sent'))).toEqual([409, 'week-sent', true]);
    expect(await said(await round('gone'))).toEqual([409, 'round-sent', true]);
    expect(await said(await oneOrder('o-gone'))).toEqual([409, 'order-sent', true]);
    expect(await said(await oneBadge('of-challenge'))).toEqual([409, 'badge-has-challenge', true]);
    expect([ids('weekly_plans').length, ids('podium_rounds').length, ids('podium_orders').length, ids('badges').length]).toEqual([2, 2, 2, 2]);
  });

  it('a round marked back to "not sent" after it arrived or was handed out stays, with its orders', async () => {
    db.tables.podium_rounds = [{ id: 'arrived', sent_at: null, received_at: '2026-12-05T00:00:00Z' }, { id: 'handed', sent_at: null, received_at: null }];
    db.tables.podium_orders = [{ id: 'o-arrived', round_id: 'arrived', delivered_at: null }, { id: 'o-handed', round_id: 'handed', delivered_at: '2026-12-06T00:00:00Z' }, { id: 'o-other', round_id: 'handed', delivered_at: null }];
    for (const id of ['arrived', 'handed']) expect(await said(await round(id))).toEqual([409, 'round-sent', true]);
    for (const id of ['o-arrived', 'o-handed']) expect(await said(await oneOrder(id))).toEqual([409, 'order-sent', true]);
    expect([ids('podium_rounds').length, ids('podium_orders').length]).toEqual([2, 3]);
    unread = ['podium_orders'];
    expect((await round('handed')).status).toBe(500);
  });

  it('the rest is deleted as before', async () => {
    for (const r of [await week('failed'), await round('open'), await oneOrder('o-open'), await oneBadge('plain'), await round('nobody'), await oneOrder('nobody')]) expect(r.status).toBe(200);
    expect([ids('weekly_plans'), ids('podium_rounds'), ids('podium_orders'), ids('badges')]).toEqual([['sent'], ['gone'], ['o-gone'], ['of-challenge']]);
  });

  it('not known whether it was sent: nothing is deleted', async () => {
    unread = ['workout_deliveries'];
    expect(await said(await week('sent'))).toEqual([503, 'week-sent-unread', true]);
    unread = ['podium_rounds'];
    expect((await oneOrder('o-gone')).status).toBe(503);
    unread = ['challenges'];
    expect((await oneBadge('of-challenge')).status).toBe(500);
    expect([ids('weekly_plans').length, ids('podium_orders').length, ids('badges').length]).toEqual([2, 2, 2]);
  });
});
