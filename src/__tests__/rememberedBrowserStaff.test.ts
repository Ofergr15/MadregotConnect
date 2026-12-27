// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** `staff_old_browser_refused` at POST /api/auth/silent-session. */
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ minted: 0, switches: [] as Row[], switchError: null as null | { code: string }, more: false as boolean | 'fails', asked: 0 }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/auth/device-token', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/device-token')>()), readDeviceToken: () => 'm@example.test', signDeviceToken: () => 'signed' }));
vi.mock('@/lib/auth/row-powers', () => ({ rowGivesMore: async (_d: unknown, id: string, caller: unknown) => {
  h.asked++; expect([id, caller]).toEqual(['m', null]);
  if (h.more === 'fails') throw new Error('unread');
  return h.more;
} }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async () => { h.minted++; return { session: { access_token: 'a' } }; } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => {
  const member = { id: 'm', name: 'M', email: 'm@example.test', role: 'runner', status: 'active', created_at: '2026-01-01' };
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq']) q[m] = () => q;
  q.ilike = async () => ({ data: [member], error: null });
  q.in = async () => (t === 'feature_enablements' ? { data: h.switchError ? null : h.switches, error: h.switchError } : { data: [], error: null });
  q.maybeSingle = async () => ({ data: member, error: null });
  return q;
} }) }));
const { POST } = await import('@/app/api/auth/silent-session/route');
const { DEVICE_COOKIE } = await import('@/lib/auth/device-token');
const { FEATURES } = await import('@/lib/features/flags');
const call = async () => {
  const r = await POST(new NextRequest('https://app.example/api/auth/silent-session', { method: 'POST' }));
  return { status: r.status, body: await r.json(), cookie: r.cookies.get(DEVICE_COOKIE)?.value };
};
const OPEN = { status: 200, body: { session: { access_token: 'a' } }, cookie: 'signed' };
const on = (scope_id: string) => [{ feature: 'staff_old_browser_refused', scope_type: 'athlete', scope_id, enabled: true }];

beforeEach(() => { Object.assign(h, { minted: 0, switches: [], switchError: null, more: true, asked: 0 }); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('off: as before, also for somebody with rights', () => {
  it('is off by default', () => expect(FEATURES.staff_old_browser_refused.defaultEnabled).toBe(false));
  it('no row', async () => { expect(await call()).toEqual(OPEN); expect(h.asked).toBe(0); });
  it('on for somebody else', async () => { h.switches = on('other'); expect(await call()).toEqual(OPEN); expect(h.asked).toBe(0); });
  it('not read', async () => { h.switchError = { code: '57014' }; expect(await call()).toEqual(OPEN); });
  it('no table of switches', async () => { h.switchError = { code: '42P01' }; expect(await call()).toEqual(OPEN); });
});

describe('on for this person', () => {
  beforeEach(() => { h.switches = on('m'); });
  it('with a right: signs in again, the answer of a browser we do not know; the cookie stays, so off is as before', async () => {
    expect(await call()).toEqual({ status: 401, body: { error: 'no_device_token' }, cookie: undefined });
    expect(h.minted).toBe(0);
    h.switches = [];
    expect(await call()).toEqual(OPEN);
  });
  it('with no right: a new session as before', async () => { h.more = false; expect(await call()).toEqual(OPEN); });
  it('rights not read: ask again, no session', async () => {
    h.more = 'fails';
    expect(await call()).toEqual({ status: 503, body: { error: 'silent_session_failed', code: 'auth_unavailable' }, cookie: undefined });
    expect(h.minted).toBe(0);
  });
});
