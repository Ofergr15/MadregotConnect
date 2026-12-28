// When a phone's push token goes: by the time in Apple's 410, by the limit of live phones, and not by registering again.
// The real sender and the real registration on an in-memory database; Apple is a stand-in. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import schemaFile from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./helpers/memory-db').createMemoryDb>, answer: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => ({ host: 'h' }), sendApns: (...a: unknown[]) => h.answer(...a) }));
import { sendPushDetailed, subscriptionsForAthletes } from '@/lib/push';
import { MAX_LIVE_DEVICES, nativeDevicesForAthletes, registerDevice } from '@/lib/watch/devices';

process.env.ENCRYPTION_KEY = 'a'.repeat(64);
const TABLES = (schemaFile as unknown as { tables: Record<string, { columns: string[] | Record<string, unknown> }> }).tables;
const SCHEMA: Record<string, string[]> = Object.fromEntries(Object.entries(TABLES).map(([t, v]) => [t, Array.isArray(v.columns) ? v.columns : Object.keys(v.columns)]));
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-27T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const TOKEN = 'ab'.repeat(32);
const devices = () => h.db.tables.athlete_devices;
const phone = (id: string, over: object = {}) => { devices().push({ id, athlete_id: 'm1', platform: 'ios', installation_id: `i-${id}`, apns_token: TOKEN, created_at: iso(NOW - 10 * DAY), revoked_at: null, ...over }); };
const live = () => devices().filter((d) => !d.revoked_at).map((d) => d.id).sort();
const send = (id: string) => sendPushDetailed([{ id, endpoint: 'apns', p256dh: '', auth: '', athlete_id: 'm1', apns_token: TOKEN }], { title: 'hi', body: 'x' });
const gone = (diedAt?: number | null) => ({ ok: false, status: 410, reason: 'Unregistered', dead: true, diedAt });

let fail: (q: QueryLog) => boolean;
let onOp: (q: QueryLog) => void;

beforeEach(() => {
  fail = () => false; onOp = () => {};
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  h.answer.mockReset();
  h.db = createMemoryDb({ schema: SCHEMA, fail: (q: QueryLog) => { onOp(q); return fail(q) ? { code: '57014', message: 'timeout' } : null; } });
  h.db.tables.app_settings = [{ key: 'maintenance_mode', value: 'off' }];
  h.db.tables.athletes = [{ id: 'm1', email: 'm1@example.test', status: 'active', notification_prefs: { quiet: false, kudos: false }, group_id: null, last_seen_at: null }];
  h.db.tables.athlete_devices = [];
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Apple says that a token is gone (410)', () => {
  it.each<[string, number | null | undefined, string | null]>([
    ['it died after this phone registered: cleared', NOW - DAY, null],
    ['it died before this phone registered it again: it stays', NOW - 11 * DAY, TOKEN],
    ['no time in the answer: cleared, as always', null, null],
    ['no time at all: cleared, as always', undefined, null],
  ])('%s', async (_what, diedAt, left) => {
    phone('p1');
    h.answer.mockResolvedValue(gone(diedAt));
    expect((await send('p1')).sent).toBe(0);
    expect(h.answer).toHaveBeenCalledTimes(1);
    expect(devices()[0]).toMatchObject({ apns_token: left, revoked_at: null });
  });
  it('another token arrived in the same row while the send was on its way: it stays', async () => {
    phone('p1');
    h.answer.mockImplementation(async () => { devices()[0].apns_token = 'cd'.repeat(32); return gone(NOW - DAY); });
    await send('p1');
    expect(devices()[0].apns_token).toBe('cd'.repeat(32));
  });
  it('only the phone that was asked about', async () => {
    phone('p1'); phone('p2', { apns_token: 'cd'.repeat(32) });
    h.answer.mockResolvedValue(gone(NOW - DAY));
    await send('p1');
    expect(devices().map((d) => d.apns_token)).toEqual([null, 'cd'.repeat(32)]);
  });
});

describe('the limit of live phones', () => {
  const add = async () => (await registerDevice(h.db.client as never, 'm1', { installationId: 'new' }, NOW) as { deviceId: string }).deviceId;
  it('a phone with a token stays, also when it was not seen for a month, and one without a token goes, also when it was seen today', async () => {
    for (let i = 1; i <= MAX_LIVE_DEVICES; i++) phone(`p${i}`, { created_at: iso(NOW - (100 - i) * DAY), last_seen_at: iso(NOW - (i === 5 ? 0 : 31) * DAY), apns_token: i === 5 ? null : `${i}${i}`.repeat(32) });
    const id = await add();
    expect(live()).toEqual(['p1', 'p2', 'p3', 'p4', id].sort());
  });
  it('two without a token: the one that was not seen for a month goes, even when it is newer', async () => {
    for (let i = 1; i <= MAX_LIVE_DEVICES; i++) phone(`p${i}`, { created_at: iso(NOW - (100 - i) * DAY), last_seen_at: iso(NOW - (i === 4 ? 31 : 29) * DAY), apns_token: i === 1 || i === 4 ? null : `${i}${i}`.repeat(32) });
    const id = await add();
    expect(live()).toEqual(['p1', 'p2', 'p3', 'p5', id].sort());
  });
  it('all with a token: the limit stays, the oldest goes, and never the one that registers, also without a token', async () => {
    for (let i = 1; i <= MAX_LIVE_DEVICES; i++) phone(`p${i}`, { created_at: iso(NOW + i * DAY), last_seen_at: iso(NOW), apns_token: `${i}${i}`.repeat(32) });
    const id = await add();
    expect(live()).toEqual(['p2', 'p3', 'p4', 'p5', id].sort());
  });
  it('none seen lately: those without a token go first, even when they are newer', async () => {
    for (let i = 1; i <= MAX_LIVE_DEVICES; i++) phone(`p${i}`, { apns_token: i > 3 ? null : `${i}${i}`.repeat(32), created_at: iso(NOW - (10 - i) * DAY) });
    const r = await registerDevice(h.db.client as never, 'm1', { installationId: 'new', apnsToken: 'ef'.repeat(32) }, NOW) as { deviceId: string };
    expect(live()).toEqual(['p1', 'p2', 'p3', 'p5', r.deviceId].sort());
  });
  it('all with a token: the oldest goes', async () => {
    for (let i = 1; i <= MAX_LIVE_DEVICES; i++) phone(`p${i}`, { apns_token: `${i}${i}`.repeat(32), created_at: iso(NOW - (10 - i) * DAY) });
    const r = await registerDevice(h.db.client as never, 'm1', { installationId: 'new', apnsToken: 'ef'.repeat(32) }, NOW) as { deviceId: string };
    expect(live()).toEqual(['p2', 'p3', 'p4', 'p5', r.deviceId].sort());
  });
});

describe('the same phone registers again every week', () => {
  it('one live row for it, the second phone and what the member chose stay, and the last thing Apple said does not count any more', async () => {
    phone('second', { apns_token: 'cd'.repeat(32) });
    const member = JSON.stringify(h.db.tables.athletes);
    const second = JSON.stringify(devices()[0]);
    let id = '';
    for (let week = 8; week >= 0; week--) {
      const at = NOW - week * 7 * DAY;
      vi.setSystemTime(at);
      id = (await registerDevice(h.db.client as never, 'm1', { platform: 'ios', installationId: 'first', apnsToken: TOKEN }, at) as { deviceId: string }).deviceId;
      devices().find((d) => d.id === id)!.created_at ??= iso(at); // the column's default
    }
    expect(live()).toEqual([id, 'second'].sort());
    expect(JSON.stringify(devices().find((d) => d.id === 'second'))).toBe(second);
    expect(JSON.stringify(h.db.tables.athletes)).toBe(member);
    h.answer.mockResolvedValue(gone(NOW - DAY));
    await send(id);
    expect((await nativeDevicesForAthletes(h.db.client as never, ['m1'])).map((d) => d.id).sort()).toEqual([id, 'second'].sort());
  });
});

describe('a registration that does not go through', () => {
  const again = (apnsToken = TOKEN) => registerDevice(h.db.client as never, 'm1', { platform: 'ios', installationId: 'i-p1', apnsToken }, NOW);
  const keys = () => h.db.tables.device_tokens.filter((k) => !k.revoked_at).map((k) => k.device_id);
  beforeEach(() => { phone('p1'); h.db.tables.device_tokens = [{ id: 'k1', device_id: 'p1', token_hash: 'x', revoked_at: null }]; });

  it.each(['athlete_devices', 'device_tokens'])('the new row in %s is not written: the phone keeps its notifications and its key', async (table) => {
    fail = (q) => q.op === 'insert' && q.table === table;
    expect(await again()).toMatchObject({ status: 500 });
    expect(live()).toEqual(['p1']);
    expect(devices()[0]).toMatchObject({ apns_token: TOKEN, revoked_at: null });
    expect(keys()).toEqual(['p1']);
  });
  it.each([['the same token', TOKEN], ['a new token', 'cd'.repeat(32)]])('it goes through with %s: only the new row is live', async (_what, token) => {
    const { deviceId } = await again(token) as { deviceId: string };
    expect(live()).toEqual([deviceId]);
    expect(keys()).toEqual([deviceId]);
  });
  it('at every moment of it the phone is reached, and once', async () => {
    const seen: number[] = [];
    let looking = false;
    onOp = (q) => {
      if (looking || q.op === 'select') return;
      looking = true;
      seen.push(new Set(devices().filter((d) => !d.revoked_at && d.apns_token).map((d) => d.apns_token)).size);
      looking = false;
    };
    await again();
    expect(seen.length).toBeGreaterThan(3);
    expect(new Set(seen)).toEqual(new Set([1]));
  });
  it('both rows live (it was cut off in the middle): one notification, and the next registration ends both', async () => {
    fail = (q) => q.op === 'update';
    await again();
    expect(live()).toHaveLength(2);
    expect(await subscriptionsForAthletes(['m1'])).toHaveLength(1);
    fail = () => false;
    const { deviceId } = await again() as { deviceId: string };
    expect(live()).toEqual([deviceId]);
  });
  it('two at once do not end each other', async () => {
    await Promise.all([again(), again()]);
    expect(live()).not.toContain('p1');
    expect(live().length).toBeGreaterThan(0);
    expect(await subscriptionsForAthletes(['m1'])).toHaveLength(1);
  });
});
