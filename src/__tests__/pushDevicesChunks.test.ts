import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/**
 * The devices of a long list of people are read 100 people at a time: the same devices as one read, each once. When a part
 * is not read, a sender that asks again waits, and any other goes on with whom it has, and says so. Made-up people.
 */
let fails: (q: QueryLog, ids: string[]) => boolean = () => false;
const reads: Array<{ table: string; ids: string[] }> = [];
const idsOf = (q: QueryLog): string[] => {
  const flat = JSON.stringify(q.filters).match(/p\d{3}/g);
  return flat ?? [];
};
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'coach_id', 'group_id', 'is_academy', 'role', 'status'],
    push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id'],
    athlete_devices: ['id', 'athlete_id', 'apns_token', 'revoked_at'],
  },
  fail: (q) => {
    const ids = idsOf(q);
    if (ids.length) reads.push({ table: q.table, ids });
    return ids.length && fails(q, ids) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null;
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => ({}) }));
const { pushReach, resolveAudience, subscriptionsForAthletes } = await import('@/lib/push');
const { sendNotification } = await import('@/lib/notifications/send');

const id = (n: number) => `p${String(n).padStart(3, '0')}`;
const people = (n: number) => Array.from({ length: n }, (_, i) => id(i));
/** Even people have a browser, every third an iPhone. */
const web = (n: number) => people(n).filter((_, i) => i % 2 === 0).map((p) => `web-${p}`);
const phone = (n: number) => people(n).filter((_, i) => i % 3 === 0).map((p) => `ios-${p}`);
const got = (devices: Array<{ id: string }>) => devices.map((d) => d.id).sort();
/** The read of `table` that has this person in it does not answer. */
const down = (table: string, person: string) => { fails = (q, ids) => q.table === table && ids.includes(person); };
let said: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fails = () => false; reads.length = 0;
  said = vi.spyOn(console, 'error').mockImplementation(() => {});
  said.mockClear();
  const all = people(250);
  db.tables.athletes = all.map((p) => ({ id: p, coach_id: COACH_ID, group_id: 'g1', is_academy: false, role: null, status: 'active' }));
  db.tables.push_subscriptions = web(250).map((d) => ({ id: d, endpoint: `e-${d}`, p256dh: 'k', auth: 'a', athlete_id: d.slice(4) }));
  db.tables.athlete_devices = phone(250).map((d) => ({ id: d, athlete_id: d.slice(4), apns_token: `t-${d}`, revoked_at: null }));
});

describe('a long list', () => {
  it('250 people: at most 100 in a read, every device once', async () => {
    expect(got(await subscriptionsForAthletes(people(250)))).toEqual([...web(250), ...phone(250)].sort());
    for (const t of ['push_subscriptions', 'athlete_devices']) expect(reads.filter((r) => r.table === t).map((r) => r.ids.length)).toEqual([100, 100, 50]);
    expect(Math.max(...reads.map((r) => r.ids.length))).toBe(100);
    expect(said).not.toHaveBeenCalled();
  });

  it('a person listed twice, and one phone on two people far apart: one push each', async () => {
    db.tables.athlete_devices.find((d) => d.id === 'ios-p240')!.apns_token = 't-ios-p000';
    const devices = await subscriptionsForAthletes([...people(250), ...people(40)]);
    expect(got(devices)).toEqual([...web(250), ...phone(250).filter((d) => d !== 'ios-p240')].sort());
  });

  it('whoever may not use the app is left out of every part; a status that was not read silences only nobody of its part', async () => {
    for (const n of [0, 120, 240]) db.tables.athletes[n].status = 'pending';
    const owners = async () => new Set((await subscriptionsForAthletes(people(250))).map((d) => d.athlete_id));
    let who = await owners();
    expect([0, 120, 240].map((n) => who.has(id(n)))).toEqual([false, false, false]);
    down('athletes', id(0));
    who = await owners();
    expect([0, 240].map((n) => who.has(id(n)))).toEqual([true, false]);
  });

  it('a hundred people are one read of each kind', async () => {
    await subscriptionsForAthletes(people(100), { orThrow: true });
    expect(reads.filter((r) => r.table !== 'athletes')).toHaveLength(2);
  });

  it('the screens count the same, and a part that was not read is "not known"', async () => {
    expect((await pushReach(people(250)))!.get(id(240))).toEqual({ devices: 2, iphone: true });
    down('athlete_devices', id(240));
    expect(await pushReach(people(250))).toBeNull();
  });
});

describe.each(['push_subscriptions', 'athlete_devices'])('a part of %s is not read', (table) => {
  const missing = (d: string) => d.startsWith(table === 'push_subscriptions' ? 'web' : 'ios') && d.slice(4) >= id(100) && d.slice(4) < id(200);
  const rest = () => [...web(250), ...phone(250)].filter((d) => !missing(d)).sort();
  beforeEach(() => down(table, id(150)));

  it('a sender that asks again waits: nobody is sent to', async () => {
    await expect(subscriptionsForAthletes(people(250), { orThrow: true })).rejects.toMatchObject({ name: 'PeopleNotRead' });
    await expect(resolveAudience('all', null)).rejects.toMatchObject({ name: 'PeopleNotRead' });
  });

  it('any other goes on with the rest, and it is said', async () => {
    const onFailedRead = vi.fn();
    expect(got(await subscriptionsForAthletes(people(250), { onFailedRead }))).toEqual(rest());
    expect(onFailedRead).toHaveBeenCalledTimes(1);
    expect(String(said.mock.calls[0][0])).toContain('not read for 100 of 250 people');
    expect(got(await resolveAudience('all', null, { someWillDo: true }))).toEqual(rest());
  });
});

describe('a kind of device that was not read at all: as it was', () => {
  it('goes on with the other kind, for every sender; none found is an error for who asks', async () => {
    fails = (q) => q.table === 'push_subscriptions';
    expect(got(await subscriptionsForAthletes(people(250), { orThrow: true }))).toEqual(phone(250).sort());
    expect(got(await subscriptionsForAthletes(people(50), { orThrow: true }))).toEqual(phone(50).sort());
    fails = (q) => q.table !== 'athletes';
    await expect(subscriptionsForAthletes(people(250), { orThrow: true, someWillDo: true })).rejects.toMatchObject({ name: 'PeopleNotRead' });
    expect(await subscriptionsForAthletes(people(250))).toEqual([]);
  });
});

describe('the one sender', () => {
  const push = () => ({ title: 't', body: 'b' });
  const run = async (kind: string, payload: object) => {
    let reached = 0;
    const deps = { sendPushLocalized: async (d: unknown[]) => { reached = d.length; return { sent: d.length, byAthlete: {} }; }, broadcastInboxOn: async () => false };
    const failed = await sendNotification(kind, { audience: 'all' }, payload as never, deps as never).then(() => false, () => true);
    return { reached: reached > 0, failed };
  };
  it('waits when its caller asks again; goes on when nobody does', async () => {
    down('push_subscriptions', id(150));
    expect(await run('custom', { push })).toEqual({ reached: false, failed: true });
    expect(await run('event_new', { push, someWillDo: true })).toEqual({ reached: true, failed: false });
    expect(await run('cheer', { title: 't', body: 'b', url: '/feed' })).toEqual({ reached: true, failed: false });
  });
});
