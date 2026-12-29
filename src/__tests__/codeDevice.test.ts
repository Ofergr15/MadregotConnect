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
const mailed = vi.hoisted(() => ({ codes: [] as string[], to: [] as string[], closed: 0 }));
let seq = 0;
const make = () => createMemoryDb({
  schema: {
    onboarding_events: ['id', 'step', 'app_version', 'meta', 'signup_request_id', 'created_at'],
    login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
    athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy'],
  },
  defaults: {
    onboarding_events: () => ({ id: uuid(), created_at: new Date(Date.now() + seq++).toISOString() }),
    login_codes: () => ({ id: uuid(), attempts: 0, created_at: new Date(Date.now() + seq++).toISOString() }),
  },
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/neutral-answer', async (orig) => ({ ...(await orig<Any>()), neutralAnswerOn: async () => false }));
vi.mock('@/lib/join-flow/http', async (orig) => ({ ...(await orig<Any>()), joinFlowOnWithin: async () => flags.flow,
  joinRoute: (_n: string, f: Any) => async (req: Request) => f(db.client, await req.json(), req) }));
vi.mock('@/lib/email', () => ({
  notifyLoginCode: async ({ code, email }: { code: string; email: string }) => { mailed.codes.push(code); mailed.to.push(email); return { ok: true }; },
  notifyAccountClosed: async () => { mailed.closed++; return { ok: true }; },
  notifyAdminJoinCodeLoad: async () => ({ ok: true }),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<Any>()), after: (f: () => unknown) => { void f(); } }));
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
  seq = 0;
  db = make();
  db.tables.athletes.push({ id: 'a1', email: A, name: 'Owner', group_id: null, status: 'active', approved: true, role: 'runner', is_academy: false });
  mailed.codes = [];
  mailed.to = [];
  mailed.closed = 0;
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

describe('the day of tries, and what else holds', () => {
  const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');
  it('with the sign-up flow on too, the newest mail works on a device that asked earlier', async () => {
    flags.flow = true;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
    later(60_000);
    await call({ action: 'send', email: A }, '198.51.100.7');
    expect((await call({ action: 'verify', email: A, code: mailed.codes.at(-1), device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  for (const flow of [false, true]) {
    it(`many tries at once on one code count only the tries they took (sign-up flow ${flow ? 'on' : 'off'})`, async () => {
      flags.flow = flow;
      const other = 'burst-device-0123456789abcdefgh';
      await call({ action: 'send', email: A, device: other }, '203.0.113.9');
      const wrong = wrongFor(mailed.codes.at(-1)!);
      await Promise.all(Array.from({ length: 200 }, (_, i) => call({ action: 'verify', email: A, code: wrong, device: other }, `203.0.${i % 4}.9`)));
      const counted = db.tables.onboarding_events.filter((r: Any) => r.step === 'code_day_try').length;
      expect(counted).toBeLessThanOrEqual(5);
      // The owner, on a browser that never signed in here, still gets in.
      later(60_000);
      await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
      expect((await call({ action: 'verify', email: A, code: mailed.codes.at(-1), device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
    });
  }
  it('past the ceiling of tries, a browser that signed in here before still gets in; another is told the day\'s limit', async () => {
    flags.flow = false;
    const { DAY_LIMITS } = await import('@/lib/auth/day-limits');
    const perCode = 5;
    for (let n = 0; n < DAY_LIMITS.try.ceiling / perCode; n++) {
      const dev = `ceiling-device-${n}-0123456789abcdef`;
      await call({ action: 'send', email: A, device: dev }, `10.20.${n}.1`);
      const wrong = wrongFor(mailed.codes.at(-1)!);
      for (let i = 0; i < perCode; i++) await call({ action: 'verify', email: A, code: wrong, device: dev }, `10.20.${n}.1`);
      later(60_000);
    }
    const known = `${DEVICE_COOKIE}=${signDeviceToken(A)}`;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7', known);
    const code = mailed.codes.at(-1)!;
    const elsewhere = await call({ action: 'verify', email: A, code: wrongFor(code), device: OWNER_DEVICE }, '198.51.100.8');
    expect([elsewhere.status, (await elsewhere.json()).code]).toEqual([429, 'day_limit']);
    expect((await call({ action: 'verify', email: A, code, device: OWNER_DEVICE }, '198.51.100.7', known)).status).toBe(200);
  });
  it('a closed account\'s notice the day refuses leaves no row and sends nothing', async () => {
    flags.flow = false;
    db.tables.athletes[0].status = 'removed';
    for (let i = 0; i < 12; i++) { later(16 * 60_000); expect((await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200); }
    expect(mailed.closed).toBe(10);
    expect(db.tables.login_codes.filter((r: Any) => Date.parse(r.created_at) > now - 15 * 60_000)).toHaveLength(0);
  });
  it('when the day cannot be counted, tries over every device are bounded and told the quarter hour\'s limit', async () => {
    flags.flow = false;
    const devs = Array.from({ length: 6 }, (_, i) => `uncounted-device-${i}-0123456789ab`);
    for (const [i, d] of devs.entries()) await call({ action: 'send', email: A, device: d }, `10.30.${i}.1`);
    const real = db.client.from.bind(db.client);
    (db.client as Any).from = (t: string) => {
      if (t === 'onboarding_events') return { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '57014' } }) }) }), delete: () => ({ eq: async () => ({ error: null }) }) };
      return real(t);
    };
    try {
      let quarter = 0;
      let compared = 0;
      for (let round = 0; round < 6; round++) for (const d of devs) {
        const res = await call({ action: 'verify', email: A, code: '999999', device: d }, '10.30.9.1');
        const body = await res.json();
        if (res.status === 429) { quarter++; expect(body.code).toBeUndefined(); }
        if (body.error === 'wrong-code') compared++;
      }
      // Each try still takes its own device's try; only 15 in the quarter hour reach a comparison.
      expect(compared).toBeLessThanOrEqual(15);
      expect(quarter).toBeGreaterThan(0);
    } finally { (db.client as Any).from = real; }
  });
  it('the web screens send the device key with every request for a code and every try', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['src/components/auth/EmailCodeSheet.tsx', 'src/app/welcome/page.tsx']) {
      expect(readFileSync(f, 'utf8'), f).toMatch(/device: codeDeviceKey\(\)/);
      expect(readFileSync(f, 'utf8'), f).toMatch(/'day_limit'/);
    }
  });
});

describe('a code is usable from the moment it is mailed', () => {
  it('a send the day refuses leaves the earlier code usable, even when that send\'s row could not be removed', async () => {
    flags.flow = false;
    for (let i = 0; i < 10; i++) { later(16 * 60_000); await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7'); }
    const tenth = mailed.codes.at(-1)!;
    const real = db.client.from.bind(db.client);
    (db.client as Any).from = (t: string) => {
      const q = real(t);
      if (t === 'login_codes') q.delete = () => ({ eq: async () => ({ error: { code: '57014' } }) });
      return q;
    };
    try {
      later(60_000);
      const refused = await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
      expect((await refused.json()).code).toBe('day_limit');
    } finally { (db.client as Any).from = real; }
    later(1_000);
    expect((await call({ action: 'verify', email: A, code: tenth, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  it('the sign-up flow\'s check is bounded over every device when the day cannot be counted', async () => {
    flags.flow = true;
    const { POST: joinVerify } = await import('@/app/api/public/join/verify/route');
    const devs = Array.from({ length: 6 }, (_, i) => `join-uncounted-${i}-0123456789abcd`);
    for (const [i, d] of devs.entries()) await call({ action: 'send', email: A, device: d }, `10.40.${i}.1`);
    const real = db.client.from.bind(db.client);
    let compared = 0;
    (db.client as Any).from = (t: string) => {
      if (t === 'onboarding_events') return { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '57014' } }) }) }), delete: () => ({ eq: async () => ({ error: null }) }) };
      return real(t);
    };
    const codes = await import('@/lib/auth/code-binding');
    const spy = vi.spyOn(codes, 'storedCodeMatches');
    try {
      for (let round = 0; round < 6; round++) for (const d of devs) {
        const res = await joinVerify(new Request('http://x/api/public/join/verify', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.40.9.1' }, body: JSON.stringify({ email: A, code: '999999', device: d }) }));
        expect(res.status).toBe(401);
      }
      compared = spy.mock.calls.length;
    } finally { (db.client as Any).from = real; spy.mockRestore(); }
    // Each try compares its device's own codes and the newest one: at most two a try, fifteen tries a quarter hour.
    expect(compared).toBeGreaterThan(0);
    expect(compared).toBeLessThanOrEqual(30);
  });
});

describe('a device\'s tries over a set of codes', () => {
  it('stay five, whatever older codes the device still has', async () => {
    flags.flow = false;
    for (let i = 0; i < 3; i++) { later(60_000); await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7'); }
    const lefts: number[] = [];
    let last = '';
    for (let i = 0; i < 8; i++) {
      const res = await call({ action: 'verify', email: A, code: '999999', device: OWNER_DEVICE }, '198.51.100.7');
      const body = await res.json();
      last = body.error;
      if (body.error === 'wrong-code') lefts.push(body.left);
    }
    expect(lefts).toEqual([4, 3, 2, 1, 0]);
    expect(last).toBe('expired');
  });
});

describe('a set of codes, the sign-up flow on, and a code gone before it was mailed', () => {
  it('with the sign-up flow on too, a device\'s tries stay five a set of codes', async () => {
    flags.flow = true;
    for (let i = 0; i < 3; i++) { later(60_000); await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7'); }
    let wrong = 0;
    let last = '';
    for (let i = 0; i < 10; i++) {
      const body = await (await call({ action: 'verify', email: A, code: '999999', device: OWNER_DEVICE }, '198.51.100.7')).json();
      if (body.error === 'wrong-code') wrong++;
      last = body.error;
    }
    expect(wrong).toBe(5);
    expect(last).toBe('expired');
  });
  it('with the sign-up flow on, a send the day refuses leaves the earlier code usable, even when its row stays', async () => {
    flags.flow = true;
    for (let i = 0; i < 10; i++) { later(16 * 60_000); await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7'); }
    const tenth = mailed.codes.at(-1)!;
    const real = db.client.from.bind(db.client);
    (db.client as Any).from = (t: string) => { const q = real(t); if (t === 'login_codes') q.delete = () => ({ eq: async () => ({ error: { code: '57014' } }) }); return q; };
    try { later(60_000); expect((await (await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7')).json()).code).toBe('day_limit'); }
    finally { (db.client as Any).from = real; }
    later(1_000);
    expect((await call({ action: 'verify', email: A, code: tenth, device: OWNER_DEVICE }, '198.51.100.7')).status).toBe(200);
  });
  it('a code gone before it was made live is not mailed, and the screen is asked to try again', async () => {
    flags.flow = false;
    const real = db.client.from.bind(db.client);
    (db.client as Any).from = (t: string) => {
      const q = real(t);
      if (t === 'login_codes') { const up = q.update.bind(q); q.update = (v: Any) => { db.tables.login_codes.length = 0; return up(v); }; }
      return q;
    };
    let res: Response;
    try { res = await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7'); } finally { (db.client as Any).from = real; }
    expect([res!.status, (await res!.json()).error]).toEqual([502, 'send-failed']);
    expect(mailed.codes.length).toBe(0);
  });
  it('only a row still being sent reads as one: a put-back code, a full-life code and spent rows do not', async () => {
    const { beingSent } = await import('@/lib/auth/code-binding');
    const t = Date.parse('2026-12-28T08:00:00Z');
    const at = (ms: number) => new Date(t + ms).toISOString();
    expect(beingSent({ created_at: at(0), expires_at: at(-5), attempts: 0 })).toBe(true);
    expect(beingSent({ created_at: at(0), expires_at: at(600_000), attempts: 2 })).toBe(false);
    expect(beingSent({ created_at: at(-300_000), expires_at: at(300_000), attempts: 4 })).toBe(false);
    expect(beingSent({ created_at: at(0), expires_at: at(0), attempts: 5 })).toBe(false);
  });
  it('when the day and the bound over every device both cannot be read, nothing is compared', async () => {
    flags.flow = false;
    await call({ action: 'send', email: A, device: OWNER_DEVICE }, '198.51.100.7');
    const code = mailed.codes.at(-1)!;
    const real = db.client.from.bind(db.client);
    (db.client as Any).from = (t: string) => {
      if (t === 'onboarding_events') return { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '57014' } }) }) }), delete: () => ({ eq: async () => ({ error: null }) }) };
      const q = real(t);
      if (t === 'login_codes') { const sel = q.select.bind(q); q.select = (cols: string, ...rest: Any[]) => (cols === 'attempts' ? { eq: () => ({ gte: () => ({ limit: async () => ({ data: null, error: { code: '57014' } }) }) }) } : sel(cols, ...rest)); }
      return q;
    };
    let res: Response;
    try { res = await call({ action: 'verify', email: A, code, device: OWNER_DEVICE }, '198.51.100.7'); } finally { (db.client as Any).from = real; }
    expect([res!.status, (await res!.json()).code]).toEqual([429, undefined]);
  });
});

describe('the sign-up flow\'s request for a code', () => {
  it('answers a member\'s address and anybody else\'s alike, also once the ceiling over every route is reached', async () => {
    flags.flow = false;
    const { POST: joinCode } = await import('@/app/api/public/join/code/route');
    const { DAY_LIMITS } = await import('@/lib/auth/day-limits');
    const other = 'nobody@example.com';
    for (let n = 0; n < DAY_LIMITS.send.ceiling; n++) {
      later(16 * 60_000);
      for (const email of [A, other]) await call({ action: 'send', email, device: `fill-device-${n}-0123456789abcdef` }, `10.50.${n}.1`);
    }
    const before = mailed.to.length;
    later(16 * 60_000);
    const ask = (email: string) => joinCode(new Request('http://x/api/public/join/code', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.51.0.1' }, body: JSON.stringify({ email }) }));
    const member = await ask(A);
    const stranger = await ask(other);
    expect([member.status, await member.json()]).toEqual([stranger.status, await stranger.json()]);
    expect(member.status).toBe(200);
    // The mail is sent after the answer: let it finish.
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    // Past the member's ceiling no code goes to the member's address; the other address still gets its own.
    expect(mailed.to.slice(before).filter((e) => e === A)).toHaveLength(0);
    expect(mailed.to.slice(before).filter((e) => e === other)).toHaveLength(1);
  });
});

describe('the sign-up flow\'s request for a code over many requests', () => {
  it('a member\'s address and anybody else\'s get the same answers, request after request, once the sign-in route filled the member\'s ceiling', async () => {
    const { withinDay, DAY_LIMITS } = await import('@/lib/auth/day-limits');
    const run = async (member: boolean) => {
      db = make();
      const email = 'x@example.com';
      if (member) for (let i = 0; i < DAY_LIMITS.send.ceiling; i++) await withinDay(db.client as never, 'send', 'email-code', email, `10.60.${i}.1`);
      const out: string[] = [];
      for (let i = 0; i < 26; i++) {
        const why = { ceiling: false };
        const ok = await withinDay(db.client as never, 'send', 'join', email, i < 20 ? `10.61.${i}.1` : '10.62.0.1', { why });
        out.push(!ok && !why.ceiling ? '429' : '200');
      }
      return out;
    };
    const member = await run(true);
    expect(member).toEqual(await run(false));
    expect(member).toContain('429');
  });
});
