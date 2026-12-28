import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Sign-in codes over a day (lib/auth/day-limits): per address and per network, on every route that mails a code or
 * checks one. The owner of an address keeps a way in on their own network once the address's day is reached, and
 * many requests at once stay within the day. Synthetic addresses only.
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const make = () => createMemoryDb({
  schema: { onboarding_events: ['id', 'step', 'app_version', 'meta', 'signup_request_id', 'created_at'] },
  defaults: { onboarding_events: () => ({ id: uuid() }) },
});
let db = make();
vi.spyOn(console, 'error').mockImplementation(() => {});

const { DAY_LIMITS, withinDay } = await import('@/lib/auth/day-limits');
const { LIMIT_STEPS } = await import('@/lib/join-flow/limits');
const A = 'owner@example.com';
const ask = (kind: 'send' | 'try', ip: string, email = A, route = 'email-code') => withinDay(db.client as never, kind, route, email, ip);
const times = async (n: number, f: () => Promise<boolean>) => { const out: boolean[] = []; for (let i = 0; i < n; i++) out.push(await f()); return out; };

beforeAll(() => { process.env.ENCRYPTION_KEY = 'k'.repeat(40); });
beforeEach(() => { db = make(); });

describe('the day of one address', () => {
  for (const kind of ['send', 'try'] as const) {
    const lim = DAY_LIMITS[kind];
    it(`${kind}: one network gets at most ${lim.perNetwork} a day`, async () => {
      expect((await times(lim.perNetwork, () => ask(kind, '10.0.0.1'))).every(Boolean)).toBe(true);
      expect(await ask(kind, '10.0.0.1')).toBe(false);
    });
    it(`${kind}: once the address had ${lim.perAddress} from all networks, a new network still gets ${lim.afterwards}, then none`, async () => {
      for (let i = 0; i < lim.perAddress; i++) expect(await ask(kind, `10.1.${i}.1`)).toBe(true);
      expect((await times(lim.afterwards, () => ask(kind, '192.168.5.5'))).every(Boolean)).toBe(true);
      expect(await ask(kind, '192.168.5.5')).toBe(false);
    });
    it(`${kind}: another address is counted on its own`, async () => {
      await times(lim.perNetwork, () => ask(kind, '10.0.0.1'));
      expect(await ask(kind, '10.0.0.1', 'other@example.com')).toBe(true);
    });
    it(`${kind}: what the owner's network used earlier that day does not take away their way in`, async () => {
      expect((await times(lim.afterwards, () => ask(kind, '192.168.5.5'))).every(Boolean)).toBe(true);
      for (const r of db.tables.onboarding_events) r.created_at = new Date(Date.now() - 2 * 3_600_000).toISOString();
      for (let i = 0; i < lim.perAddress; i++) await ask(kind, `10.1.${i}.1`);
      expect((await times(lim.afterwards, () => ask(kind, '192.168.5.5'))).every(Boolean)).toBe(true);
    });
    it(`${kind}: a refused request is not counted, also many at once`, async () => {
      for (let i = 0; i < lim.perAddress; i++) await ask(kind, `10.1.${i}.1`);
      const rows = db.tables.onboarding_events.length;
      const burst = await Promise.all(Array.from({ length: 30 }, () => ask(kind, '10.9.9.9')));
      const passed = burst.filter(Boolean).length;
      expect(passed).toBeLessThanOrEqual(lim.afterwards);
      expect(db.tables.onboarding_events.length).toBe(rows + passed);
      // The owner, on their own network, still gets in.
      expect(await ask(kind, '192.168.5.5')).toBe(true);
    });
    it(`${kind}: many at once from one network stay within ${lim.perNetwork}`, async () => {
      const got = await Promise.all(Array.from({ length: lim.perNetwork * 3 }, () => ask(kind, '10.0.0.9')));
      expect(got.filter(Boolean).length).toBeLessThanOrEqual(lim.perNetwork);
    });
  }
  it('mails are counted per route, tries for every route together', async () => {
    await times(DAY_LIMITS.send.perNetwork, () => ask('send', '10.0.0.1'));
    expect(await ask('send', '10.0.0.1', A, 'join')).toBe(true);
    await times(DAY_LIMITS.try.perNetwork, () => ask('try', '10.0.0.1'));
    expect(await ask('try', '10.0.0.1', A, 'join')).toBe(false);
  });
  it('counts only the last day', async () => {
    await times(DAY_LIMITS.try.perNetwork, () => ask('try', '10.0.0.1'));
    for (const r of db.tables.onboarding_events) r.created_at = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect(await ask('try', '10.0.0.1')).toBe(true);
  });
  it('stores no address or network, and its rows go with the nightly clean-up', async () => {
    await ask('send', '10.0.0.1'); await ask('try', '10.0.0.1');
    const text = JSON.stringify(db.tables.onboarding_events);
    expect(text).not.toContain(A);
    expect(text).not.toContain('10.0.0.1');
    for (const r of db.tables.onboarding_events) expect(LIMIT_STEPS as readonly string[]).toContain(r.step);
  });
  it('a count that cannot be made does not shut anyone out', async () => {
    const key = process.env.ENCRYPTION_KEY; delete process.env.ENCRYPTION_KEY;
    try { expect(await ask('try', '10.0.0.1')).toBe(true); } finally { process.env.ENCRYPTION_KEY = key; }
  });
});
