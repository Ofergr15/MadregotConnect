// PUT /api/notifications on a waiting message to one track of the academy: changing it goes by the track's rule, cancelling is every approver's.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ on: true, down: false, caller: {} as object }));
const db = createMemoryDb({
  schema: {
    scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id',
      'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'last_sent_at', 'status', 'created_by', 'updated_at'],
  },
  fail: (q) => (h.down && q.op === 'select' ? { code: '57014', message: 'timeout' } : null),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => h.on && k === 'academy_track_audience' }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'staff@example.test' }) }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));

const { PUT } = await import('@/app/api/notifications/route');
const put = async (body: object) => { const r = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ id: 'n1', ...body }) })); return [r.status, ((await r.json()) as { code?: string }).code]; };
const as = (role: string) => { h.caller = { athleteId: 'x', role, roles: [role], isStaff: true, isSuperUser: false }; };
const FUTURE = new Date(Date.now() + 3 * 86_400_000).toISOString();
const row = () => db.tables.scheduled_notifications[0];
const seed = (over: object = {}) => {
  db.tables.scheduled_notifications.length = 0;
  db.tables.scheduled_notifications.push({ id: 'n1', kind: 'custom', title_he: 'a', body_he: 'b', title_en: null, body_en: null, url: '/dashboard', image_url: null, audience_type: 'academy_online', audience_id: null,
    schedule_type: 'once_at', scheduled_at: FUTURE, recur_interval: null, recur_unit: null, next_run_at: FUTURE, last_sent_at: null, status: 'scheduled', created_by: 's', updated_at: null, ...over });
};
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); Object.assign(h, { on: true, down: false }); as('academy_coach'); seed(); });

const CHANGES: Array<[string, object]> = [['its words', { title_he: 'z' }], ['its hour', { scheduled_at: FUTURE, schedule_type: 'once_at' }], ['to everybody', { audience_type: 'all' }], ['to the academy', { audience_type: 'academy' }]];
describe('a waiting message to one track', () => {
  it.each(CHANGES)('%s: another approver may not, and it stays as it was; the academy manager may', async (_n, change) => {
    const before = { ...row() };
    expect(await put(change)).toEqual([403, 'track_audience_not_yours']);
    expect(row()).toEqual(before);
    as('academy_manager');
    expect((await put(change))[0]).toBe(200);
    expect(row()).toMatchObject(change);
  });
  it('skipping a week goes by the same rule', async () => {
    const next = new Date(Date.now() + 86_400_000);
    seed({ schedule_type: 'recurring', recur_interval: 1, recur_unit: 'week', next_run_at: next.toISOString() });
    const sunday = new Date(next); sunday.setUTCDate(next.getUTCDate() - next.getUTCDay());
    const skip = { skip_week: sunday.toISOString().slice(0, 10) }, before = { ...row() };
    expect(await put(skip)).toEqual([403, 'track_audience_not_yours']);
    expect(row()).toEqual(before);
    as('academy_manager');
    expect((await put(skip))[0]).toBe(200);
  });
  it('cancelling: every approver, also with the switch off', async () => {
    h.on = false;
    expect((await put({ status: 'cancelled' }))[0]).toBe(200);
    expect(row().status).toBe('cancelled');
  });
  it('the switch off: nobody changes it', async () => {
    as('academy_manager'); h.on = false;
    expect(await put({ title_he: 'z' })).toEqual([409, 'track_audience_off']);
  });
  it('who it is for was not read: an error, and nothing changes', async () => {
    h.down = true;
    expect((await put({ title_he: 'z' }))[0]).toBe(500);
    expect(row().title_he).toBe('a');
  });
  it('one that already went out answers so, as before', async () => {
    seed({ status: 'sent' });
    expect(await put({ title_he: 'z' })).toEqual([409, 'not_waiting']);
  });
});
it('a message to everybody is edited by any approver as before, and not aimed at a track', async () => {
  seed({ audience_type: 'all' });
  expect((await put({ title_he: 'z' }))[0]).toBe(200);
  expect(await put({ audience_type: 'academy_teams' })).toEqual([403, 'track_audience_not_yours']);
});
