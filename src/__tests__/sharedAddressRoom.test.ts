import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A hall on one network address (`shared_address_room`, club switch, off by default). Off: 40 join forms and 300 answers of the
 * waiting screen a minute, as always, and once more than that ask, everybody is refused. On: 400 and 3000. The switch is read only
 * past the usual number, not read = off, and what one person may send does not change. Synthetic data only.
 */
const sw = vi.hoisted(() => ({ on: false, fails: false, reads: 0, mails: 0 }));
vi.mock('@/lib/features/server', () => ({
  readClubEnablementRows: async (keys: string[]) => {
    if (keys[0] === 'shared_address_room') {
      sw.reads += 1;
      if (sw.fails) throw new Error('no answer');
    }
    return { rows: sw.on ? keys.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })) : [], failed: false };
  },
  readEnablementRows: async () => ({ rows: [], failed: false }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from() {
      const chain: Record<string, unknown> = { insert: () => Promise.resolve({ error: null }), maybeSingle: async () => ({ data: null, error: null }) };
      for (const k of ['select', 'update', 'eq', 'in', 'is', 'limit']) chain[k] = () => chain;
      return chain;
    },
  }),
}));
vi.mock('@/lib/email', () => ({ notifyAdminNewSignupRequest: async () => { sw.mails += 1; }, notifyRegistrationReceived: async () => {} }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));

const signup = (await import('@/app/api/public/signup/route')).POST;
const status = (await import('@/app/api/public/signup/status/route')).POST;
const { __resetSharedRoom, SHARED_ROOM } = await import('@/lib/onboarding/shared-address');
const { __resetRateLimit } = await import('@/lib/onboarding/signup-status');

const ask = (body: unknown, ip: string) => new Request('https://example.test/api', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) });
/** Every test has a hall of its own: the join form's counter lives as long as the module. */
let hall = 0;
const HALL = () => `203.0.113.${hall}`;
const join = async (n: number, email = `runner${n}@example.test`) => (await signup(ask({ email }, HALL()))).status;
const wait = async (n: number) => (await status(ask({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, secret: 'x' }, HALL()))).status;
const many = async (from: number, to: number, one: (n: number) => Promise<number>) => {
  const out: number[] = [];
  for (let n = from; n <= to; n++) out.push(await one(n));
  return out.filter((s) => s === 429).length;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:00:00Z') });
  hall += 1;
  Object.assign(sw, { on: false, fails: false, reads: 0, mails: 0 });
  __resetSharedRoom();
  __resetRateLimit();
});
afterEach(() => vi.useRealTimers());

describe('the join form', () => {
  it('off: the 41st from one address in a minute is refused, and mails nobody', async () => {
    expect(await many(1, 40, join)).toBe(0);
    expect(sw.reads).toBe(0);
    expect(await join(41)).toBe(429);
    expect(sw.mails).toBe(40);
  });
  it('on: up to 400, then refused', async () => {
    sw.on = true;
    expect(await many(1, SHARED_ROOM.joins, join)).toBe(0);
    expect(await join(SHARED_ROOM.joins + 1)).toBe(429);
    expect(sw.reads).toBe(1);
  });
  it('on: one person still has five a minute', async () => {
    sw.on = true;
    await many(1, 41, join);
    expect(await many(1, 6, (n) => join(n, 'same@example.test'))).toBe(1);
  });
  it('the switch was not read: off', async () => {
    sw.fails = true;
    expect(await many(1, 41, join)).toBe(1);
  });
});

describe('the waiting screen', () => {
  /** One minute of a hall: every screen asks five times. */
  const minute = async (screens: number) => {
    let refused = 0;
    for (let round = 0; round < 5; round++) {
      refused += await many(1, screens, wait);
      vi.advanceTimersByTime(12_000);
    }
    return refused;
  };
  it('off: with 60 screens everybody is answered, with 100 nobody is after the first minute', async () => {
    expect(await minute(60)).toBe(0);
    hall += 100;
    await minute(100);
    expect(await minute(100)).toBe(500);
  });
  it('on: 100 screens are all answered, minute after minute', async () => {
    sw.on = true;
    expect(await minute(100)).toBe(0);
    expect(await minute(100)).toBe(0);
  });
  it('on: one request still has 30 a minute', async () => {
    sw.on = true;
    expect(await many(1, 31, () => wait(1))).toBe(1);
  });
  it('turned off again: back to the usual number within half a minute', async () => {
    sw.on = true;
    expect(await minute(100)).toBe(0);
    sw.on = false;
    vi.advanceTimersByTime(31_000);
    await minute(100);
    expect(await minute(100)).toBe(500);
  });
});
