import { randomUUID as uuid } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Requirements for the sign-in code (POST /api/auth/email-code), run against the real route over an in-memory
 * database. Synthetic addresses only.
 * - A code asked for on one device stays usable on that device, whatever other devices type meanwhile.
 * - Over a day, an address gets a bounded number of mails from all networks together, and a device that has signed in
 *   to the address before still gets its code.
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const A = 'owner@example.com';
const flags = vi.hoisted(() => ({ flow: false }));
const mailed = vi.hoisted(() => ({ codes: [] as string[] }));
let seq = 0;
const make = () => createMemoryDb({
  schema: {
    onboarding_events: ['id', 'step', 'app_version', 'meta', 'signup_request_id', 'created_at'],
    login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
    athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy'],
  },
  defaults: {
    onboarding_events: () => ({ id: uuid(), created_at: new Date(Date.now() + (seq++ % 1000)).toISOString() }),
    login_codes: () => ({ id: uuid(), attempts: 0, created_at: new Date(Date.now() + (seq++ % 1000)).toISOString() }),
  },
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/neutral-answer', async (orig) => ({ ...(await orig<Any>()), neutralAnswerOn: async () => false }));
vi.mock('@/lib/join-flow/http', async (orig) => ({ ...(await orig<Any>()), joinFlowOnWithin: async () => flags.flow }));
vi.mock('@/lib/email', () => ({
  notifyLoginCode: async ({ code }: { code: string }) => { mailed.codes.push(code); return { ok: true }; },
  notifyAccountClosed: async () => ({ ok: true }),
}));
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: async () => ({ ok: true, body: { ok: true, athleteId: 'a1' } }) }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));
vi.spyOn(console, 'error').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});

beforeAll(() => { process.env.ENCRYPTION_KEY = 'k'.repeat(40); });
const { POST } = await import('@/app/api/auth/email-code/route');
const { signDeviceToken, DEVICE_COOKIE } = await import('@/lib/auth/device-token');

const call = (body: Any, ip: string, cookie?: string) => POST(new Request('http://x/api/auth/email-code', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
}));
const OWNER_DEVICE = 'owner-device-0123456789abcdefABCDEF';
let now = Date.parse('2026-12-28T08:00:00Z');
const later = (ms: number) => { now += ms; vi.setSystemTime(now); };

beforeEach(() => {
  db = make();
  db.tables.athletes.push({ id: 'a1', email: A, name: 'Owner', group_id: null, status: 'active', approved: true, role: 'runner', is_academy: false });
  mailed.codes = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  now = Date.parse('2026-12-28T08:00:00Z');
  vi.setSystemTime(now);
});
afterAll(() => { vi.useRealTimers(); });

for (const flow of [false, true]) {
  describe(`a code stays with the device that asked for it (sign-up flow ${flow ? 'on' : 'off'})`, () => {
    it('ten codes asked for on the owner\'s device are each usable there, whatever another network types first', async () => {
      flags.flow = flow;
      let signedIn = 0;
      for (let round = 0; round < 10; round++) {
        later(16 * 60_000);
        expect((await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
        const code = mailed.codes.at(-1)!;
        const wrong = code === '000000' ? '111111' : '000000';
        for (let i = 0; i < 5; i++) await call({ action: 'verify', email: A, code: wrong }, '203.0.113.9');
        const res = await call({ action: 'verify', email: A, code, device: OWNER_DEVICE }, '198.51.100.7');
        if (res.status === 200) signedIn++;
      }
      expect(signedIn).toBe(10);
    });
  });
}

describe('the mails of one address over a day, from all networks together', () => {
  it('stay under a ceiling, and a device that signed in before still gets its code', async () => {
    flags.flow = false;
    // Many networks at once, again and again over an hour.
    for (let wave = 0; wave < 6; wave++) {
      await Promise.all(Array.from({ length: 100 }, (_, n) => call({ action: 'send', email: A }, `10.${n}.0.1`)));
      later(10 * 60_000);
    }
    const strangers = mailed.codes.length;
    expect(strangers).toBeLessThanOrEqual(30);
    const known = `${DEVICE_COOKIE}=${signDeviceToken(A)}`;
    later(16 * 60_000);
    expect((await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7', known)).status).toBe(200);
    expect(mailed.codes.length).toBe(strangers + 1);
  });
});

describe('a code and its device, one request at a time', () => {
  it('an app that sends no key asks for and uses codes as before', async () => {
    flags.flow = false;
    expect((await call({ action: 'send', email: A }, '198.51.100.7')).status).toBe(200);
    expect((await call({ action: 'verify', email: A, code: mailed.codes.at(-1) }, '198.51.100.7')).status).toBe(200);
  });
  it('a code asked for with a key is not usable without it, and the try uses none of its tries', async () => {
    flags.flow = false;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
    const code = mailed.codes.at(-1)!;
    expect((await call({ action: 'verify', email: A, code }, '203.0.113.9')).status).toBe(401);
    expect((await call({ action: 'verify', email: A, code, device: 'another-device-0123456789abcdef' }, '203.0.113.9')).status).toBe(401);
    expect(db.tables.login_codes.every((r: Any) => r.attempts === 0)).toBe(true);
    expect((await call({ action: 'verify', email: A, code, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  it('the quarter hour of one device is its own: other devices asking first do not hold its code back', async () => {
    flags.flow = false;
    for (let i = 0; i < 3; i++) await call({ action: 'send', email: A }, `10.7.${i}.1`);
    expect((await call({ action: 'send', email: A }, '10.7.9.1')).status).toBe(429);
    expect((await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  it('many requests at once from one device get at most three codes in a quarter hour', async () => {
    flags.flow = false;
    const res = await Promise.all(Array.from({ length: 20 }, () => call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7')));
    expect(res.filter((r) => r.status === 200).length).toBe(3);
    expect(mailed.codes.length).toBe(3);
    expect(db.tables.login_codes.length).toBe(3);
    // Those refused used nothing of the day: the next quarter hours still get their codes.
    for (let q = 0; q < 2; q++) {
      later(16 * 60_000);
      expect((await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
    }
  });
  it('tries from another device with a key of its own use nothing of the owner\'s code either', async () => {
    flags.flow = false;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
    const code = mailed.codes.at(-1)!;
    const other = 'stranger-device-0123456789abcdef';
    await call({ action: 'send', email: A, device: other }, '203.0.113.9');
    for (let i = 0; i < 8; i++) await call({ action: 'verify', email: A, code: code === '000000' ? '111111' : '000000', device: other }, '203.0.113.9');
    expect((await call({ action: 'verify', email: A, code, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  it('the newest mail works on a device that asked earlier, and the try is charged to that device\'s own code', async () => {
    flags.flow = false;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
    later(60_000);
    await call({ action: 'send', email: A }, '198.51.100.7');
    const newest = mailed.codes.at(-1)!;
    expect((await call({ action: 'verify', email: A, code: newest, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  it('a device with no code of its own cannot try one, and learns nothing', async () => {
    flags.flow = false;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
    const res = await call({ action: 'verify', email: A, code: mailed.codes.at(-1), device: 'empty-device-0123456789abcdef' }, '203.0.113.9');
    expect([res.status, (await res.json()).error]).toEqual([401, 'expired']);
  });
  it('only the device cookie of this address lifts the ceiling, and only a real one', async () => {
    const { signedInHereBefore } = await import('@/lib/auth/code-binding');
    const req = (cookie: string) => new Request('http://x', { headers: { cookie } });
    expect(signedInHereBefore(req(`${DEVICE_COOKIE}=${signDeviceToken(A)}`), A)).toBe(true);
    expect(signedInHereBefore(req(`a=1; ${DEVICE_COOKIE}=${signDeviceToken('other@example.com')}`), A)).toBe(false);
    expect(signedInHereBefore(req(`${DEVICE_COOKIE}=${signDeviceToken(A)!.slice(0, -2)}xx`), A)).toBe(false);
    expect(signedInHereBefore(req(`${DEVICE_COOKIE}=bad; ${DEVICE_COOKIE}=${signDeviceToken(A)}`), A)).toBe(true);
    expect(signedInHereBefore(req(''), A)).toBe(false);
  });
  it('when the day cannot be counted, the address\'s quarter hour holds over every device', async () => {
    flags.flow = false;
    const real = db.client.from.bind(db.client);
    (db.client as Any).from = (t: string) => {
      if (t === 'onboarding_events') return { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '57014' } }) }) }), delete: () => ({ eq: async () => ({ error: null }) }) };
      return real(t);
    };
    try {
      const res = await Promise.all(Array.from({ length: 12 }, (_, i) => call({ action: 'send', email: A, device: `burst-device-${i}-0123456789abcdef` }, `10.8.${i}.1`)));
      expect(res.filter((r) => r.status === 200).length).toBeLessThanOrEqual(3);
      expect(mailed.codes.length).toBeLessThanOrEqual(3);
    } finally { (db.client as Any).from = real; }
  });
  it('the day\'s limit is said apart from the quarter hour\'s', async () => {
    flags.flow = false;
    let last: Response | null = null;
    for (let i = 0; i < 11; i++) { later(16 * 60_000); last = await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7'); }
    expect(last!.status).toBe(429);
    expect((await last!.json()).code).toBe('day_limit');
    for (let i = 0; i < 3; i++) await call({ action: 'send', email: A, device: 'quarter-device-0123456789abcdef' }, '198.51.100.8');
    const quarter = await call({ action: 'send', email: A, device: 'quarter-device-0123456789abcdef' }, '198.51.100.8');
    expect(quarter.status).toBe(429);
    expect((await quarter.json()).code).toBeUndefined();
  });
});

describe('the sign-up flow\'s check of a code (lib/join-flow/codes)', () => {
  it('looks at, counts and charges only the codes of the device that asks', async () => {
    const { matchCode, mayTryCode } = await import('@/lib/join-flow/codes');
    const { boundHash } = await import('@/lib/auth/code-binding');
    const { hashCode } = await import('@/lib/auth/email-code');
    const live = new Date(Date.now() + 600_000).toISOString();
    db.tables.login_codes.push({ id: uuid(), email: A, code_hash: boundHash(A, hashCode(A, '424242')!, OWNER_DEVICE), expires_at: live, attempts: 0, created_at: new Date().toISOString() });
    // Another device's tries find nothing of the owner's to compare or charge.
    expect(await mayTryCode(db.client as never, A)).toBe('no-code');
    for (let i = 0; i < 40; i++) expect((await matchCode(db.client as never, A, '000000')).answer).toBe('wrong');
    expect(db.tables.login_codes[0].attempts).toBe(0);
    expect(await mayTryCode(db.client as never, A, OWNER_DEVICE)).toBe('yes');
    expect((await matchCode(db.client as never, A, '424242', OWNER_DEVICE)).answer).toBe('right');
  });
});
