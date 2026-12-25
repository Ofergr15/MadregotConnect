// The club-updates setting could not be read. That is an error for the admin, never "off, with no writers": the next
// save would store that. For everybody else it stays closed. The real routes; synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
let db: ReturnType<typeof createMemoryDb>;
let failRead = false;
let caller: Record<string, unknown>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: caller }) }));

const admin = { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, canApprove: true };
const writer = { athleteId: A, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false, canApprove: false };
const stored = () => JSON.parse(String(db.tables.app_settings.find((r) => r.key === 'club_updates')!.value));
const writes = () => db.log.filter((q) => q.op !== 'select');
const route = () => import('@/app/api/admin/club-updates/route');
const get = async () => (await route()).GET(new Request('http://x/api/admin/club-updates'));
const put = async (b: object) => (await route()).PUT(new Request('http://x/api/admin/club-updates', { method: 'PUT', body: JSON.stringify(b) }));

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  failRead = false; caller = admin;
  db = createMemoryDb({
    fail: (q) => (failRead && q.table === 'app_settings' && q.op === 'select' ? { message: 'timeout', code: '57014' } : null),
    schema: { app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'coach_id', 'name', 'avatar_url', 'role', 'extra_roles', 'status'], club_updates: ['id'] },
  });
  db.tables.app_settings.push({ key: 'club_updates', value: JSON.stringify({ enabled: true, writerIds: [A, B] }), updated_at: null });
});

describe('the admin', () => {
  it('not read: the page gets an error, not an empty setting', async () => {
    failRead = true;
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty('config');
  });
  it.each([[{ enabled: false }], [{ writerIds: [A] }], [{ enabled: true, writerIds: [] }]])('not read: saving %j is an error and writes nothing', async (body) => {
    failRead = true;
    expect((await put(body)).status).toBe(503);
    expect(writes()).toEqual([]);
    expect(stored()).toEqual({ enabled: true, writerIds: [A, B] });
  });
  it('read: one field changes, the other stays', async () => {
    expect(await (await put({ enabled: false })).json()).toEqual({ config: { enabled: false, writerIds: [A, B] } });
    expect(await (await put({ writerIds: [B] })).json()).toEqual({ config: { enabled: false, writerIds: [B] } });
  });
  it('nothing stored yet is not a failure', async () => {
    db.tables.app_settings.length = 0;
    expect((await (await get()).json()).config).toEqual({ enabled: false, writerIds: [] });
    expect((await put({ enabled: true })).status).toBe(200);
    expect(stored()).toEqual({ enabled: true, writerIds: [] });
  });
});

describe('everybody else, while it is not read', () => {
  it('a writer is not let in, and the admin page stays theirs alone', async () => {
    caller = writer; failRead = true;
    const { clubUpdatesCaller } = await import('@/lib/club-updates/access');
    expect(await clubUpdatesCaller(new Request('http://x'))).toMatchObject({ access: { admin: false, canWrite: false, canRead: false }, cfgFailed: true });
    expect((await get()).status).toBe(403);
    expect((await put({ enabled: true })).status).toBe(403);
    failRead = false;
    expect(await clubUpdatesCaller(new Request('http://x'))).toMatchObject({ access: { canWrite: true }, cfgFailed: false });
  });
  it('/api/me/capabilities still answers, with club updates closed', async () => {
    caller = writer; failRead = true;
    const { GET } = await import('@/app/api/me/capabilities/route');
    const res = await GET(new Request('http://x/api/me/capabilities'));
    expect(res.status).toBe(200);
    expect((await res.json()).clubUpdates).toEqual({ read: false, write: false, admin: false });
  });
});
