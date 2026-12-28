import { randomUUID as uuid } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Sign-in codes over a day (lib/auth/day-limits): per address and per network, on every route that mails a code or
 * checks one. The owner of an address keeps a way in on their own network once the address's day is reached, and
 * many requests at once stay within the day. Synthetic addresses only.
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let seq = 0;
const make = () => createMemoryDb({
  schema: { onboarding_events: ['id', 'step', 'app_version', 'meta', 'signup_request_id', 'created_at'] },
  // Rows made one after another carry later times, as the database's clock gives them.
  defaults: { onboarding_events: () => ({ id: uuid(), created_at: new Date(Date.now() + (seq++)).toISOString() }) },
});
let db = make();
vi.spyOn(console, 'error').mockImplementation(() => {});

const { DAY_LIMITS, letThrough, withinDay } = await import('@/lib/auth/day-limits');
const { LIMIT_STEPS } = await import('@/lib/join-flow/limits');
const A = 'owner@example.com';
const ask = (kind: 'send' | 'try', ip: string, email = A, route = 'email-code', signedInBefore = false) => withinDay(db.client as never, kind, route, email, ip, { signedInBefore });
/** The owner on a browser that has signed in to the address before (its device cookie), which the ceiling does not hold. */
const owner = (kind: 'send' | 'try', ip: string) => ask(kind, ip, A, 'email-code', true);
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
    it(`${kind}: a network within its ${lim.perNetwork} a day still gets ${lim.afterwards} an hour once the address's day is reached`, async () => {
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
      expect(passed).toBe(lim.afterwards);
      expect(db.tables.onboarding_events.length).toBe(rows + passed);
      // The owner, on their own network, still gets in.
      expect(await ask(kind, '192.168.5.5')).toBe(true);
    });
    it(`${kind}: of many at once from one network while the address has 3 places left, exactly what the limits allow go on`, async () => {
      for (let i = 0; i < lim.perAddress - 3; i++) await ask(kind, `10.1.${i}.1`);
      const rows = db.tables.onboarding_events.length;
      const burst = await Promise.all(Array.from({ length: 30 }, () => ask(kind, '10.7.7.7')));
      // The 3 places, and then the network's hourly few, which those 3 count toward.
      const allowed = Math.min(lim.perNetwork, Math.max(3, lim.afterwards));
      expect(burst.filter(Boolean).length).toBe(allowed);
      expect(db.tables.onboarding_events.length).toBe(rows + allowed);
    });
    it(`${kind}: two at once with one place left on a network: one goes on`, async () => {
      await times(lim.perNetwork - 1, () => ask(kind, '10.0.0.9'));
      const two = await Promise.all([ask(kind, '10.0.0.9'), ask(kind, '10.0.0.9')]);
      expect(two.filter(Boolean).length).toBe(1);
      expect(await ask(kind, '10.0.0.9')).toBe(false);
    });
    it(`${kind}: many at once from one network stay within ${lim.perNetwork}`, async () => {
      const got = await Promise.all(Array.from({ length: lim.perNetwork * 3 }, () => ask(kind, '10.0.0.9')));
      expect(got.filter(Boolean).length).toBe(Math.min(lim.perNetwork, lim.perAddress));
    });
  }
  for (const kind of ['send', 'try'] as const) {
    const lim = DAY_LIMITS[kind];
    it(`${kind}: what a network was let through stays counted when the address's day is reached later`, async () => {
      expect((await times(lim.perNetwork, () => ask(kind, '10.0.0.1'))).every(Boolean)).toBe(true);
      // Five minutes apart, the last of them an hour ago.
      db.tables.onboarding_events.forEach((r, i, all) => { r.created_at = new Date(Date.now() - 3_600_000 - (all.length - i) * 5 * 60_000).toISOString(); });
      for (let i = 0; i < lim.perAddress; i++) await ask(kind, `10.1.${i}.1`);
      expect(await ask(kind, '10.0.0.1')).toBe(false);
    });
    it(`${kind}: rows of other networks still being decided are not counted for the address`, async () => {
      await ask(kind, '10.3.3.3');
      const { to } = db.tables.onboarding_events[0].meta;
      const step = db.tables.onboarding_events[0].step;
      const now = new Date().toISOString();
      for (let i = 0; i < 2 * lim.perAddress; i++) db.tables.onboarding_events.push({ id: uuid(), step, app_version: 'x', meta: { to, pair: `deciding-${i}`, route: 'x' }, created_at: now });
      // The address has one let through, so the owner's network is on the day's rule, not the hourly few. (Rows still
      // being decided do hold places of the ceiling over all networks, which the owner's signed-in browser is not held by.)
      const n = Math.min(lim.perNetwork, lim.afterwards + 3);
      expect((await times(n, () => owner(kind, '192.168.5.5'))).every(Boolean)).toBe(true);
    });
    it(`${kind}: a row of the network that was never marked counts for it once a minute has passed`, async () => {
      await ask(kind, '10.4.4.4');
      const mine = db.tables.onboarding_events[0];
      for (let i = 0; i < lim.perAddress; i++) await ask(kind, `10.1.${i}.1`);
      const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
      for (let i = 0; i < lim.perNetwork; i++) db.tables.onboarding_events.push({ id: uuid(), step: mine.step, app_version: 'x', meta: { to: mine.meta.to, pair: mine.meta.pair, route: mine.meta.route }, created_at: old });
      expect(await ask(kind, '10.4.4.4')).toBe(false);
    });
  }
  for (const kind of ['send', 'try'] as const) {
    const lim = DAY_LIMITS[kind];
    it(`${kind}: over all networks together, an address gets at most ${lim.ceiling} a day, also many at once`, async () => {
      const burst = await Promise.all(Array.from({ length: 4 * lim.ceiling }, (_, i) => ask(kind, `10.${i % 250}.${Math.floor(i / 250)}.1`)));
      expect(burst.filter(Boolean).length).toBeLessThanOrEqual(lim.ceiling);
      expect(burst.filter(Boolean).length).toBeGreaterThan(0);
      for (let i = 0; i < 3; i++) expect(await ask(kind, `172.16.${i}.1`)).toBe(false);
      // A browser that has signed in to the address before is not held by the ceiling, only by its own network's day.
      expect(await owner(kind, '192.168.5.5')).toBe(true);
    });
  }
  it('mails are counted per route, tries for every route together', async () => {
    await times(DAY_LIMITS.send.perNetwork, () => ask('send', '10.0.0.1'));
    expect(await ask('send', '10.0.0.1', A, 'join')).toBe(true);
    await times(DAY_LIMITS.try.perNetwork, () => ask('try', '10.0.0.1'));
    expect(await ask('try', '10.0.0.1', A, 'join')).toBe(false);
  });
  it('a network gets at most its day\'s number also while a row let through is not marked yet', () => {
    const lim = DAY_LIMITS.send;
    const t0 = Date.parse('2026-12-28T00:00:00Z');
    const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
    // Nine marked: seven hours earlier, then two an hour before r10; r10 let through by its own request, not marked yet.
    const rows = [...Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, created_at: at(-300 + i), ok: true })),
      { id: 'm7', created_at: at(0), ok: true }, { id: 'm8', created_at: at(1), ok: true },
      { id: 'r10', created_at: at(59.5) }, { id: 'r11', created_at: at(60.5) }];
    expect(letThrough(rows, lim, 5, 'r10').has('r10')).toBe(true);
    // r11 reads with the address's day reached and the oldest row out of the hour: it is not the 11th.
    expect(letThrough(rows, lim, 11, 'r11').has('r11')).toBe(false);
  });
  it('rows made at the same moment are taken in id order, the same answer for every request that reads them', () => {
    const at = new Date().toISOString();
    const rows = ['c', 'a', 'b'].map((id) => ({ id, created_at: at }));
    const lim = { perNetwork: 2, perAddress: 20, afterwards: 2 };
    expect([...letThrough(rows, lim, 0)]).toEqual(['a', 'b']);
    expect([...letThrough([...rows].reverse(), lim, 0)]).toEqual(['a', 'b']);
  });
  it('with more than a thousand rows on the address from other networks, the owner still gets in on their own', async () => {
    const day = new Date(Date.now() - 60_000).toISOString();
    for (let i = 0; i < 1500; i++) db.tables.onboarding_events.push({ id: uuid(), step: 'code_day_try', app_version: 'x', meta: {}, created_at: day });
    // The address's own rows, made as other networks' rows are: let through, then counted for the address.
    for (let i = 0; i < DAY_LIMITS.try.perAddress; i++) await ask('try', `10.2.${i}.1`);
    for (const r of db.tables.onboarding_events) if (!r.meta?.to) r.meta = { ...db.tables.onboarding_events.find((x) => x.meta?.to)!.meta, pair: `other-${r.id}` };
    expect((await times(DAY_LIMITS.try.afterwards, () => owner('try', '192.168.5.5'))).every(Boolean)).toBe(true);
    expect(await owner('try', '192.168.5.5')).toBe(false);
  });
  it('a refused row that cannot be taken back at first is taken back on the second try', async () => {
    await times(DAY_LIMITS.send.perNetwork, () => ask('send', '10.0.0.1'));
    const rows = db.tables.onboarding_events.length;
    const real = db.client.from.bind(db.client);
    let failed = false;
    (db.client as Any).from = (t: string) => {
      const q = real(t);
      const del = q.delete.bind(q);
      q.delete = () => { if (!failed) { failed = true; return { eq: async () => ({ error: { code: '57014' } }) }; } return del(); };
      return q;
    };
    try { expect(await ask('send', '10.0.0.1')).toBe(false); } finally { (db.client as Any).from = real; }
    expect(failed).toBe(true);
    expect(db.tables.onboarding_events.length).toBe(rows);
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
