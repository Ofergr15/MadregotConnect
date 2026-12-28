import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/**
 * The later steps of a long send read 100 people at a time too: maintenance, muted, quiet hours, the language, two installs on
 * one phone. What a failed read means did not change, and it holds for the people of the failed part alone. And the whole
 * club is read past 1,000 people. Made-up people; nothing leaves the process (lib/push-dry-run).
 */
let fails: (q: QueryLog, ids: string[]) => boolean = () => false;
const sizes: number[] = [];
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'coach_id', 'group_id', 'is_academy', 'role', 'status', 'email', 'notification_prefs', 'extra_roles', 'last_seen_at', 'notifications_seen_at', 'created_at'],
    scheduled_notifications: ['kind', 'url', 'audience_type', 'audience_id', 'status', 'last_sent_at', 'created_by', 'actor_athlete_id'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
    app_settings: ['key', 'value'],
    push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
  },
  fail: (q) => {
    const ids: string[] = q.op === 'select' ? JSON.stringify(q.filters).match(/p\d{4}/g) ?? [] : [];
    if (ids.length) sizes.push(ids.length);
    return ids.length && fails(q, ids) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null;
  },
});
/** The database gives at most 1,000 rows to a read that asks for no range. */
const client = { ...db.client, from: (t: string) => Object.assign(db.client.from(t), { rangeTo: 999 }) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
const { allAthleteIds, computeUnreadCounts, followersWhoPickedOrAll, localesForAthletes, resolveAudience, sendPushDetailed, subscriptionsForAthletes } = await import('@/lib/push');
const { surveyAudienceIds } = await import('@/lib/surveys');
const { setPushDryRun } = await import('@/lib/push-dry-run');

const id = (n: number) => `p${String(n).padStart(4, '0')}`;
const people = (n: number) => Array.from({ length: n }, (_, i) => id(i));
/** One in the first part, one in the part that fails, one in the last. */
const THREE = [id(10), id(150), id(240)];
const NOW = new Date('2026-12-01T10:00:00Z');
const reached: string[] = [];
const sendAll = async (payload: object = {}) => {
  reached.length = 0; sizes.length = 0;
  const devices = await subscriptionsForAthletes(people(250));
  await sendPushDetailed(devices, { title: 't', body: 'b', badge: 1, category: 'news', ...payload } as never);
  expect(Math.max(...sizes)).toBe(100);
  return new Set(reached);
};
/** Whom of the three it reached, and how many in all. */
const of = (r: Set<string>) => [...THREE.map((p) => r.has(`d-${p}`)), r.size];
const downPart = (table: string, columns: string) => { fails = (q, ids) => q.table === table && String(q.columns).replace(/\s/g, '') === columns && ids.includes(id(150)); };
const club = (n: number) => people(n).map((p) => ({ id: p, coach_id: COACH_ID, group_id: 'g1', is_academy: false, role: null, status: 'active', email: `${p}@example.test`, notification_prefs: { quietHours: { enabled: false, from: '22:00', to: '07:00' } } as object }));
const person = (p: string) => db.tables.athletes.find((a) => a.id === p)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  fails = () => false;
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  setPushDryRun((d) => { reached.push(d.subscriptionId); return { ok: true }; });
  db.tables.athletes = club(250);
  db.tables.push_subscriptions = people(250).map((p) => ({ id: `d-${p}`, endpoint: `https://x.test/${p}`, p256dh: 'k', auth: 'a', athlete_id: p, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T09:00:00Z', user_agent: 'ua' }));
  db.tables.app_settings = [];
  db.tables.push_deliveries = [];
  db.tables.scheduled_notifications = [];
  db.tables.feature_enablements = [];
});
afterAll(() => { setPushDryRun(null); vi.useRealTimers(); });

describe('a send to 250 people, one part of a read fails', () => {
  it('muted: nobody who muted it is sent to; not read, the people of that part alone are', async () => {
    for (const p of THREE) person(p).notification_prefs = { ...(person(p).notification_prefs as object), news: false };
    expect(of(await sendAll())).toEqual([false, false, false, 247]);
    downPart('athletes', 'id,role,notification_prefs');
    expect(of(await sendAll())).toEqual([false, true, false, 248]);
  });

  it('a push of two categories is dropped only for whoever muted both, in every part', async () => {
    for (const p of THREE) person(p).notification_prefs = { ...(person(p).notification_prefs as object), news: false, events: p === THREE[2] };
    expect(of(await sendAll({ orCategory: 'events' }))).toEqual([false, false, true, 248]);
  });

  it('quiet hours: kept in every part; not read, open for that part alone', async () => {
    for (const p of THREE) person(p).notification_prefs = { quietHours: { enabled: true, from: '08:00', to: '20:00' } };
    expect(of(await sendAll())).toEqual([false, false, false, 247]);
    downPart('athletes', 'id,notification_prefs');
    expect(of(await sendAll())).toEqual([false, true, false, 248]);
  });

  it('maintenance: only who is on the list; not read, nobody of that part and still those of the others', async () => {
    db.tables.app_settings = [{ key: 'maintenance_mode', value: 'on' }, { key: 'maintenance_allow', value: THREE.map((p) => `${p}@example.test`).join(',') }];
    expect(of(await sendAll())).toEqual([true, true, true, 3]);
    downPart('athletes', 'id,email');
    expect(of(await sendAll())).toEqual([true, false, true, 2]);
  });

  it('two installs on one phone get one copy; not read, both for that part alone', async () => {
    db.tables.push_subscriptions.push(...THREE.map((p) => ({ id: `second-${p}`, endpoint: `https://x.test/2-${p}`, p256dh: 'k', auth: 'a', athlete_id: p, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T08:00:00Z', user_agent: 'ua' })));
    expect((await sendAll()).size).toBe(250);
    downPart('push_subscriptions', 'id,athlete_id,created_at,last_success_at,user_agent');
    const r = await sendAll();
    expect([r.size, ...THREE.map((p) => r.has(`second-${p}`))]).toEqual([251, false, true, false]);
  });

  it('the language: everybody their own; not read, the default for that part alone', async () => {
    for (const p of THREE) person(p).notification_prefs = { language: 'en' };
    const of3 = async () => { const m = await localesForAthletes(people(250)); return THREE.map((p) => m.get(p) ?? 'none'); };
    const all = await of3();
    expect(all).toEqual(['en', 'en', 'en']);
    downPart('athletes', 'id,notification_prefs');
    expect(await of3()).toEqual(['en', 'none', 'en']);
  });
});

describe('one runner with 250 followers', () => {
  it('only who picked the runner or follows everybody; not read, all of that part alone', async () => {
    const choose = (p: string, teammateRuns: object) => { person(p).notification_prefs = { teammateRuns }; };
    for (const p of people(250)) choose(p, { scope: 'all', picked: [] });
    for (const p of THREE) choose(p, { scope: 'picked', picked: ['somebody-else'] });
    choose(id(20), { scope: 'picked', picked: ['the-runner'] });
    const told = async () => { const t = await followersWhoPickedOrAll(client as never, people(250), 'the-runner'); return [...THREE, id(20)].map((p): boolean | number => t.includes(p)).concat(t.length); };
    expect(await told()).toEqual([false, false, false, true, 247]);
    downPart('athletes', 'id,role,notification_prefs');
    expect(await told()).toEqual([false, true, false, true, 248]);
  });
});

describe('the number on the icon of 250 people (+1 is the push itself)', () => {
  const PERSON = 'id,group_id,role,is_academy,last_seen_at,notifications_seen_at,created_at';
  const counts = async () => { sizes.length = 0; const c = await computeUnreadCounts(people(250)); expect(Math.max(...sizes)).toBe(100); return [...THREE.map((p) => c[p]), Object.keys(c).length]; };
  const note = (kind: string) => db.tables.scheduled_notifications.push({ kind, url: '/x', audience_type: 'all', audience_id: null, status: 'sent', last_sent_at: '2026-11-30T00:00:00Z' });
  beforeEach(() => { for (const a of db.tables.athletes) Object.assign(a, { extra_roles: null, last_seen_at: '2026-11-01T00:00:00Z', notifications_seen_at: '2026-11-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' }); });

  it('each their own; not read, 1 for that part alone', async () => {
    note('custom');
    expect(await counts()).toEqual([2, 2, 2, 250]);
    downPart('athletes', PERSON);
    expect(await counts()).toEqual([2, 1, 2, 250]);
  });

  it('what they muted is not counted; not read, it is for that part alone', async () => {
    note('custom');
    for (const p of THREE) person(p).notification_prefs = { news: false };
    expect(await counts()).toEqual([1, 1, 1, 250]);
    downPart('athletes', 'id,notification_prefs');
    expect(await counts()).toEqual([1, 2, 1, 250]);
  });

  it('a hidden shoe alert is not counted; not read who has a role, it is for that part alone', async () => {
    note('shoe_limit');
    db.tables.feature_enablements = [{ feature: 'native_shoes_hidden', scope_type: 'role', scope_id: 'coach', enabled: true, set_by: null, set_at: null }, { feature: 'native_shoes_hidden', scope_type: 'club', scope_id: '*', enabled: false, set_by: null, set_at: null }];
    for (const p of THREE) person(p).extra_roles = ['coach'];
    expect(await counts()).toEqual([1, 1, 1, 250]);
    downPart('athletes', 'id,extra_roles');
    expect(await counts()).toEqual([1, 2, 1, 250]);
  });
});

describe('the whole club past 1,000 people', () => {
  it('all of them are read: a broadcast, who did not answer, a poll', async () => {
    db.tables.athletes = club(1250);
    db.tables.push_subscriptions = [{ ...db.tables.push_subscriptions[0], athlete_id: id(1249) }];
    expect((await resolveAudience('all', null)).map((d) => d.athlete_id)).toEqual([id(1249)]);
    expect(new Set(await allAthleteIds()).size).toBe(1250);
    expect(new Set(await surveyAudienceIds(client as never, 'all', null)).size).toBe(1250);
  });
});
