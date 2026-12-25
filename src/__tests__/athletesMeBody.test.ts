// PUT and GET /api/athletes/me and the height and weight, which have a read and a write of their own. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb, uid, type MemoryDbOptions } from './helpers/memory-db';

const h = vi.hoisted(() => ({ db: null as null | { client: unknown } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db!.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireCallerForAthlete: async (_r: unknown, id: string) => ({ denied: null, caller: { athleteId: id, isStaff: false, isSuperUser: false } }),
}));
const { GET, PUT } = await import('@/app/api/athletes/me/route');

const COLS = ['id', 'name', 'email', 'garmin_auth', 'strava_auth', 'strava_enabled', 'data_source', 'onboarding_status', 'avatar_url', 'created_at', 'approved_at',
  'birth_date', 'gender', 'shoe_size', 'group_id', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at',
  'shirt_size', 'phone', 'discoverable', 'pants_size', 'tights_size', 'socks_size', 'week_start_day', 'hr_trace_public'];
let id: string;
let row: () => Record<string, unknown>;
const world = (o: { columns?: boolean; fail?: MemoryDbOptions['fail'] } = {}) => {
  const db = createMemoryDb({ schema: { athletes: o.columns === false ? COLS : [...COLS, 'height_cm', 'weight_kg'] }, fail: o.fail });
  h.db = db;
  id = uid();
  db.tables.athletes.push({ id, name: 'Synthetic Runner', phone: '0500000000', ...(o.columns === false ? {} : { height_cm: 175, weight_kg: 70 }) });
  row = () => db.tables.athletes[0];
};
const put = async (change: Record<string, unknown>) => {
  const res = await PUT(new NextRequest('http://x/api/athletes/me', { method: 'PUT', body: JSON.stringify({ id, ...change }) }));
  return { status: res.status, athlete: (await res.json()).athlete };
};
const readFails: MemoryDbOptions['fail'] = (q) => (q.op === 'select' && q.columns?.includes('height_cm') ? { code: '57014', message: 'timeout' } : null);
beforeEach(() => world());

describe('height or weight alone', () => {
  it.each([
    [{ heightCm: 180 }, { height_cm: 180, weight_kg: 70 }, { heightCm: 180, weightKg: 70 }],
    [{ weightKg: 72.5 }, { height_cm: 175, weight_kg: 72.5 }, { heightCm: 175, weightKg: 72.5 }],
    [{ weightKg: null }, { height_cm: 175, weight_kg: null }, { heightCm: 175, weightKg: null }],
  ])('%j is stored, and the answer shows it', async (change, stored, shown) => {
    const r = await put(change);
    expect(r.status).toBe(200);
    expect(row()).toMatchObject({ ...stored, phone: '0500000000' });
    expect(r.athlete).toMatchObject({ name: 'Synthetic Runner', bodySaved: true, ...shown });
  });
  it('out of range: not stored, and the answer does not say it was', async () => {
    const r = await put({ heightCm: 17 });
    expect(row().height_cm).toBe(175);
    expect(r.athlete).not.toHaveProperty('bodySaved');
    expect(r.athlete).not.toHaveProperty('heightCm');
  });
  it('a write that fails says so', async () => {
    world({ fail: (q) => (q.op === 'update' ? { code: '57014', message: 'timeout' } : null) });
    expect((await put({ heightCm: 180 })).athlete).toMatchObject({ bodySaved: false, heightCm: 175 });
  });
});

describe('height and weight that could not be read', () => {
  const get = () => GET(new NextRequest(`http://x/api/athletes/me?id=${id}`));

  it('GET is an error, not a 200 with both empty', async () => {
    world({ fail: readFails });
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty('athlete');
  });
  it('GET with a good read, and with a database that has no such columns yet, is a 200', async () => {
    expect((await (await get()).json()).athlete).toMatchObject({ heightCm: 175, weightKg: 70 });
    world({ columns: false });
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).athlete).toMatchObject({ heightCm: null, weightKg: null });
  });
  it.each([[{ phone: '0511111111' }], [{ weightKg: 72.5 }]])('PUT %j is saved, and the answer leaves both out', async (change) => {
    world({ fail: readFails });
    const r = await put(change);
    expect(r.status).toBe(200);
    expect(r.athlete).not.toHaveProperty('heightCm');
    expect(r.athlete).not.toHaveProperty('weightKg');
    expect(row()).toMatchObject('phone' in change ? { phone: '0511111111', weight_kg: 70 } : { weight_kg: 72.5 });
  });
});

describe('the heart-rate setting', () => {
  const get = async () => (await (await GET(new NextRequest(`http://x/api/athletes/me?id=${id}`))).json()).athlete;
  const on = (code: string | null, value: boolean | null = false) => {
    world({ fail: (q) => (code && q.op === 'select' && q.columns?.includes('hr_trace_public') ? { code, message: 'x' } : null) });
    row().hr_trace_public = value;
  };
  it('not read: null and a flag, never a made-up "on"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    on('57014');
    expect(await get()).toMatchObject({ hrTracePublic: null, hrTraceUnread: true, name: 'Synthetic Runner' });
  });
  it.each([[null, false, false], [null, true, true], [null, null, true], ['42703', false, null]] as const)(
    'error %s, stored %s: %s, and no flag', async (code, stored, shown) => {
      on(code, stored);
      const athlete = await get();
      expect(athlete.hrTracePublic).toBe(shown);
      expect(athlete).not.toHaveProperty('hrTraceUnread');
    });
});
