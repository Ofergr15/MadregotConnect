import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/**
 * Who a push goes to could not be read. It used to reach nobody and be marked as sent. Now the claim of the scanner is
 * given back and the next run sends it, once. When somebody was reached it stays marked: trying again would tell them twice.
 */

let fails: (q: QueryLog) => boolean = () => false;
const COLS = ['id', 'kind', 'status', 'schedule_type', 'recur_interval', 'recur_unit', 'next_run_at', 'last_sent_at', 'updated_at', 'sent_count', 'audience_type', 'audience_id', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'survey_id'];
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'coach_id', 'group_id', 'is_academy', 'role', 'status', 'academy_track', 'is_youth', 'extra_roles'],
    push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id'],
    athlete_devices: ['id', 'athlete_id', 'apns_token', 'revoked_at'],
    scheduled_notifications: COLS,
    surveys: ['id', 'closes_at'],
    survey_responses: ['survey_id', 'athlete_id'],
  },
  fail: (q) => (fails(q) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
});
const sent: string[][] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => ({}) }));
vi.mock('@/lib/push', async (orig) => ({
  ...(await orig<object>()),
  sendPushLocalized: async (subs: Array<{ athlete_id: string }>) => { sent.push(subs.map((s) => s.athlete_id)); return { sent: subs.length, byAthlete: {} }; },
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));

let apart = false;
vi.mock('@/lib/features/club-switch', async (orig) => ({ ...(await orig<object>()), clubSwitchOn: async (k: string) => k === 'academy_online_apart' && apart }));
const { resolveAudience, subscriptionsForAthletes } = await import('@/lib/push');
const { GET } = await import('@/app/api/cron/notifications/route');
const scan = () => GET(new Request('http://x/api/cron/notifications'));
const DUE = '2026-10-18T05:00:00.000Z';
const row = () => db.tables.scheduled_notifications[0];
const down = (...tables: string[]) => { fails = (q) => q.op === 'select' && tables.includes(q.table); };

beforeEach(() => {
  fails = () => false; sent.length = 0; apart = false;
  delete process.env.CRON_SECRET;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const t of Object.keys(db.tables)) db.tables[t] = [];
  db.tables.athletes = ['a1', 'a2'].map((id) => ({ id, coach_id: COACH_ID, group_id: 'g1', is_academy: true, role: null, status: 'active' }));
  db.tables.push_subscriptions = [{ id: 's1', endpoint: 'e', p256dh: 'k', auth: 'a', athlete_id: 'a1' }];
  db.tables.athlete_devices = [{ id: 'd2', athlete_id: 'a2', apns_token: 'tok', revoked_at: null }];
  db.tables.scheduled_notifications = [{ id: 'n1', kind: 'custom', status: 'scheduled', schedule_type: 'once_at', next_run_at: DUE, last_sent_at: null, sent_count: 0, audience_type: 'all', audience_id: null, title_he: 'x', body_he: 'y' }];
});

describe('the people of a send', () => {
  it.each([['all', null], ['group', 'g1'], ['academy', null]])('%s, not read: an error, not nobody', async (type, id) => {
    expect((await resolveAudience(type, id)).map((s) => s.athlete_id)).toEqual(['a1', 'a2']);
    down('athletes');
    await expect(resolveAudience(type, id)).rejects.toMatchObject({ name: 'PeopleNotRead' });
  });

  it('academy_online_apart: a pack send leaves out whom staff marked online; the academy, the club and a teammate\'s post do not', async () => {
    db.tables.athletes[0].academy_track = 'online';
    const who = async (...a: Parameters<typeof resolveAudience>) => (await resolveAudience(...a)).map((s) => s.athlete_id);
    expect(await who('group', 'g1')).toEqual(['a1', 'a2']);
    apart = true;
    expect(await who('group', 'g1')).toEqual(['a2']);
    const whole: Array<Parameters<typeof resolveAudience>> = [['group', 'g1', { wholePack: true }], ['academy', null], ['all', null], ['athlete', 'a1']];
    for (const a of whole) expect(await who(...a)).toContain('a1');
  });

  it('devices: one kind not read goes on with the other; none found and not read is an error, only for who asks', async () => {
    const all = (orThrow = true) => subscriptionsForAthletes(['a1', 'a2'], { orThrow });
    down('push_subscriptions');
    expect((await all()).map((s) => s.athlete_id)).toEqual(['a2']);
    down('push_subscriptions', 'athlete_devices');
    await expect(all()).rejects.toMatchObject({ name: 'PeopleNotRead' });
    expect(await all(false)).toEqual([]);
    fails = () => false;
    expect(await subscriptionsForAthletes(['nobody'], { orThrow: true })).toEqual([]); // read, and there are none
  });
});

describe('the every-minute scanner', () => {
  it('the club was not read: not marked as sent, and the next run sends it once', async () => {
    down('athletes');
    await scan();
    expect(row()).toMatchObject({ status: 'scheduled', next_run_at: DUE, last_sent_at: null, sent_count: 0 });
    fails = () => false;
    await scan();
    await scan();
    expect(sent).toEqual([['a1', 'a2']]);
    expect(row()).toMatchObject({ status: 'sent', sent_count: 2 });
  });

  it('a recurring one keeps the run it missed', async () => {
    Object.assign(row(), { schedule_type: 'recurring', recur_interval: 1, recur_unit: 'week' });
    down('athletes');
    await scan();
    expect(row().next_run_at).toBe(DUE);
    fails = () => false;
    await scan();
    await scan();
    expect(sent).toHaveLength(1);
  });

  it('some were reached: marked, and nobody is told twice', async () => {
    down('push_subscriptions');
    await scan();
    fails = () => false;
    await scan();
    expect(sent).toEqual([['a2']]);
  });

  it('cancelled by staff while it could not be read: stays cancelled', async () => {
    fails = (q) => { if (q.table !== 'athletes') return false; row().status = 'cancelled'; return true; };
    await scan();
    expect(row().status).toBe('cancelled');
  });

  it("a poll's reminder: who answered was not read, so nobody who did is asked; the next run asks the rest", async () => {
    Object.assign(row(), { kind: 'survey_reminder', survey_id: 'p1' });
    db.tables.surveys = [{ id: 'p1', closes_at: null }];
    db.tables.survey_responses = [{ survey_id: 'p1', athlete_id: 'a1' }];
    down('survey_responses');
    await scan();
    expect(sent).toEqual([]);
    expect(row().status).toBe('scheduled');
    fails = () => false;
    await scan();
    expect(sent).toEqual([['a2']]);
    expect(row().status).toBe('silent');
  });

  it.each([['survey_reminder_answered', ['a1']], ['survey_reminder_all', ['a1', 'a2']]])('%s goes to its own people, once', async (kind, people) => {
    Object.assign(row(), { kind, survey_id: 'p1' });
    db.tables.surveys = [{ id: 'p1', closes_at: null }];
    db.tables.survey_responses = [{ survey_id: 'p1', athlete_id: 'a1' }];
    await scan();
    expect(sent).toEqual([people]);
    expect(row().status).toBe('silent');
    await scan();
    expect(sent).toHaveLength(1);
  });
});
