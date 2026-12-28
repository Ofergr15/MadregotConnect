// R147 (`staff_shared_password_closed`, off by default, for the whole club): the shared staff password opens nothing. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';

const SCHEMA = {
  athletes: ['id', 'email', 'name', 'role', 'group_id', 'status'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
const made = vi.fn(async () => ({ session: { access_token: 't' }, error: null }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: () => made() }));
vi.mock('@/lib/auth/device-token', () => ({ DEVICE_COOKIE: 'd', DEVICE_COOKIE_OPTIONS: {}, signDeviceToken: () => null }));

const { POST } = await import('@/app/api/admin/login/route');
const throttle = await import('@/lib/auth/password-login-throttle');
const { FEATURES, SERVER_READ_FEATURES, isAdminOnlyFeature } = await import('@/lib/features/flags');

const login = async (password: string, email = 'boss@example.test') => {
  const r = await POST(new NextRequest('http://x/api/admin/login', { method: 'POST', body: JSON.stringify({ email, password }) }));
  return { status: r.status, body: await r.json() };
};
const row = (enabled: boolean, scope = 'club', id = '*') => ({ id: `${scope}${id}`, feature: 'staff_shared_password_closed', scope_type: scope, scope_id: id, enabled });
const start = (o: Partial<MemoryDbOptions> = {}) => {
  db = createMemoryDb({ schema: SCHEMA, ...o });
  db.tables.athletes?.push({ id: 'a1', email: 'boss@example.test', name: 'Boss', role: 'admin', group_id: null, status: 'active' });
};
const OPEN = { status: 200, body: { success: true, email: 'boss@example.test', name: 'Boss', role: 'admin', athleteId: 'a1', groupId: null, session: { access_token: 't' } } };
const WRONG = { status: 401, body: { error: 'Invalid credentials' } };

beforeEach(() => {
  vi.stubEnv('ADMIN_PASSWORD', 'right-one');
  throttle.resetLoginThrottle();
  made.mockClear();
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  start();
});

describe('the shared staff password', () => {
  it('is open by default, and only the owner may close it', async () => {
    expect(FEATURES.staff_shared_password_closed.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('staff_shared_password_closed')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('staff_shared_password_closed');
    expect(await login('right-one')).toEqual(OPEN);
  });
  it('off: every answer is as before, and a wrong one reads nothing', async () => {
    expect(await login('guess')).toEqual(WRONG);
    expect(db.log).toEqual([]);
    expect(await login('right-one', 'nobody@example.test')).toEqual({ status: 404, body: { error: 'User not found' } });
    db.tables.athletes[0].role = 'runner';
    expect(await login('right-one')).toEqual({ status: 403, body: { error: 'Not authorized as admin' } });
  });
  it('off, or closed for one person or one role only: still open for everybody', async () => {
    for (const r of [row(false), row(true, 'athlete', 'a1'), row(true, 'role', 'admin')]) {
      db.tables.feature_enablements = [r];
      expect(await login('right-one')).toEqual(OPEN);
    }
  });
  it('no table yet, or a switch that was not read: as before', async () => {
    const { feature_enablements: _f, ...rest } = SCHEMA;
    start({ schema: rest });
    expect(await login('right-one')).toEqual(OPEN);
    start({ fail: (q) => (q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null) });
    expect(await login('right-one')).toEqual(OPEN);
  });
  it('closed: the right one is a wrong one, for everybody, and no session is made', async () => {
    db.tables.feature_enablements = [row(true)];
    expect(await login('right-one')).toEqual(WRONG);
    expect(await login('right-one', 'nobody@example.test')).toEqual(WRONG);
    expect(made).not.toHaveBeenCalled();
  });
  it('closed: the tries are counted the same, and off opens it again', async () => {
    db.tables.feature_enablements = [row(true)];
    for (let i = 0; i < throttle.MAX_ATTEMPTS; i++) expect(await login('right-one')).toEqual(WRONG);
    expect((await login('right-one')).status).toBe(429);
    throttle.resetLoginThrottle();
    db.tables.feature_enablements = [row(false)];
    expect(await login('right-one')).toEqual(OPEN);
  });
});
