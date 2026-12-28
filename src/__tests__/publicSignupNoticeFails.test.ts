// A request that is saved stays a success, whatever happens to the notices about it: the same answer, the status key included.
// The real route on an in-memory database; synthetic people only, nothing is sent.
import { randomUUID as uuid } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const MAIL = 'dana.levi@example.test';
let countFails: 'no' | 'error' | 'throws' = 'no';
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'created_at'],
    athletes: ['id', 'name', 'email', 'status'],
    onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'channel', 'meta', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  defaults: { signup_requests: () => ({ id: uuid(), created_at: new Date().toISOString() }) },
});
let db = make();
/** The head count of who waits is the one read here that may fail; every other query is the real one. */
const client = () => ({
  from: (table: string) => {
    const q = (db.client as { from: (t: string) => Record<string, unknown> }).from(table);
    return new Proxy(q, {
      get(target, key) {
        const own = Reflect.get(target, key) as unknown;
        if (key !== 'select' || typeof own !== 'function') return typeof own === 'function' ? own.bind(target) : own;
        return (cols: string, opts?: { head?: boolean }) => {
          if (!opts?.head || countFails === 'no') return own.call(target, cols, opts);
          if (countFails === 'throws') throw new Error(`count of ${MAIL} failed`);
          return { eq: async () => ({ count: null, error: { code: '57014' } }) };
        };
      },
    });
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));
const notices = vi.hoisted(() => ({ staff: vi.fn(), mail: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: unknown) => notices.staff(o) }));
vi.mock('@/lib/email', () => ({ notifyAdminNewSignupRequest: (o: unknown) => notices.mail(o), notifyRegistrationReceived: (o: unknown) => notices.mail(o) }));
const { POST } = await import('@/app/api/public/signup/route');

let ip = 0;
const ask = async () => {
  const res = await POST(new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': `10.8.0.${++ip}` }, body: JSON.stringify({ email: MAIL, fullName: 'Dana Levi', onb: 'v2' }) }));
  return { status: res.status, body: await res.json() };
};
const saidInLog = () => (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().map(String).join(' ');
const saved = { status: 200, body: { ok: true, state: 'new', request: { id: expect.any(String), secret: expect.any(String), createdAt: expect.any(String) } } };

beforeEach(() => {
  db = make(); countFails = 'no';
  notices.staff.mockReset().mockResolvedValue({ recipients: 1, sent: 1 });
  notices.mail.mockReset().mockResolvedValue({ ok: true });
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a request whose notice fails', () => {
  it('as before when nothing fails, and nothing is logged', async () => {
    expect(await ask()).toEqual(saved);
    expect(saidInLog()).toBe('');
  });

  it.each([
    ['the push throws', () => notices.staff.mockRejectedValue(Object.assign(new Error(`no route to ${MAIL}`), { code: 'ECONNREFUSED' }))],
    ['the count throws', () => { countFails = 'throws'; }],
    ['every notice throws', () => { notices.staff.mockRejectedValue(new Error(MAIL)); notices.mail.mockRejectedValue(new Error(MAIL)); }],
  ])('%s: the same answer with the key, one waiting row, and no address in the log', async (_name, fail) => {
    fail();
    expect(await ask()).toEqual(saved);
    expect(db.tables.signup_requests).toHaveLength(1);
    expect(db.tables.signup_requests[0]).toMatchObject({ email: MAIL, status: 'pending' });
    expect(saidInLog()).toContain('Failed to push a new signup request');
    expect(saidInLog()).not.toContain(MAIL);
  });

  it('a count that cannot be read still rings the approvers, as one who waits', async () => {
    countFails = 'error';
    expect(await ask()).toEqual(saved);
    const { copy } = notices.staff.mock.calls[0][0] as { copy: (l: 'he') => { title: string; body: string } };
    expect(copy('he').body).not.toContain('null');
  });

  it('a push that is not sure it reached everybody is logged', async () => {
    notices.staff.mockResolvedValue({ recipients: 0, sent: 0, failed: true });
    expect(await ask()).toEqual(saved);
    expect(saidInLog()).toContain('may not have reached every approver');
  });
});
