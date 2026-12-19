import { afterEach, describe, expect, it, vi } from 'vitest';
import { PUSH_DEAD_DAYS, countIosDevices, lastReceipt, pushLooksDead, type DeviceReceipt } from '@/lib/push-health';

/**
 * Edge cases of lib/push-health: window boundaries, several devices, failed reads.
 * The basic rules and the #108 case are in pushHealth.test.ts. Synthetic rows only.
 */
const NOW = Date.parse('2026-12-18T10:00:00.000Z');
const DAY = 86_400_000;
const WINDOW = PUSH_DEAD_DAYS * DAY;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const device = (o: Partial<DeviceReceipt> = {}): DeviceReceipt => ({ created_at: ago(60 * DAY), last_success_at: null, ...o });

afterEach(() => { vi.useRealTimers(); });

describe('countIosDevices', () => {
  type Db = Parameters<typeof countIosDevices>[0];
  const dbWith = (read: () => PromiseLike<{ count: number | null; error: unknown }>): Db => {
    const q = { eq: () => q, is: read };
    return { from: () => ({ select: () => q }) };
  };

  it('returns zero, not null, when no iPhone is registered', async () => {
    expect(await countIosDevices(dbWith(async () => ({ count: 0, error: null })))).toBe(0);
  });
  it('reads a missing count without an error as zero', async () => {
    expect(await countIosDevices(dbWith(async () => ({ count: null, error: null })))).toBe(0);
  });
  it('is null on an error even when a count came with it', async () => {
    expect(await countIosDevices(dbWith(async () => ({ count: 3, error: { message: 'synthetic' } })))).toBeNull();
  });
  it('is null when the read rejects', async () => {
    expect(await countIosDevices(dbWith(() => Promise.reject(new Error('synthetic'))))).toBeNull();
  });
  it('is null when the client throws before the read', async () => {
    const db: Db = { from: () => { throw new Error('synthetic'); } };
    expect(await countIosDevices(db)).toBeNull();
  });
});

describe('pushLooksDead', () => {
  it('is true for an old device that never showed anything, from one push sent', () => {
    expect(pushLooksDead([device()], 1, NOW)).toBe(true);
  });
  it('is true only when every one of several devices is silent', () => {
    const silent = [device(), device({ last_success_at: ago(30 * DAY) })];
    expect(pushLooksDead(silent, 4, NOW)).toBe(true);
    expect(pushLooksDead([...silent, device({ last_success_at: ago(DAY) })], 4, NOW)).toBe(false);
  });
  it('counts a receipt exactly at the window edge as alive, and 1 ms older as dead', () => {
    expect(pushLooksDead([device({ last_success_at: ago(WINDOW) })], 1, NOW)).toBe(false);
    expect(pushLooksDead([device({ last_success_at: ago(WINDOW + 1) })], 1, NOW)).toBe(true);
  });
  it('treats a device registered exactly at the window edge as new, and 1 ms older as not', () => {
    expect(pushLooksDead([device({ created_at: ago(WINDOW) })], 1, NOW)).toBe(false);
    expect(pushLooksDead([device({ created_at: ago(WINDOW + 1) })], 1, NOW)).toBe(true);
  });
  it('waits for a new device even when the old one is silent', () => {
    expect(pushLooksDead([device(), device({ created_at: ago(DAY) })], 9, NOW)).toBe(false);
  });
  it('compares instants, not text: a receipt with a UTC offset', () => {
    // 12:00+02:00 is 10:00Z, exactly the edge; 11:59+02:00 is a minute before it.
    expect(pushLooksDead([device({ last_success_at: '2026-12-11T12:00:00+02:00' })], 1, NOW)).toBe(false);
    expect(pushLooksDead([device({ last_success_at: '2026-12-11T11:59:00+02:00' })], 1, NOW)).toBe(true);
  });
  it('does not call a phone dead on a receipt it cannot read', () => {
    expect(pushLooksDead([device({ last_success_at: 'not a date' })], 1, NOW)).toBe(false);
  });
  it('measures from the current time by default', () => {
    vi.useFakeTimers();
    const devices = [device({ last_success_at: ago(0) })];
    vi.setSystemTime(NOW + WINDOW);
    expect(pushLooksDead(devices, 1)).toBe(false);
    vi.setSystemTime(NOW + WINDOW + 1);
    expect(pushLooksDead(devices, 1)).toBe(true);
  });
});

describe('lastReceipt', () => {
  it('is null with no devices, and when none ever showed a push', () => {
    expect(lastReceipt([])).toBeNull();
    expect(lastReceipt([device(), device()])).toBeNull();
  });
  it('finds the newest receipt wherever it sits, past devices without one', () => {
    const [newest, middle, oldest] = [1, 5, 20].map((d) => device({ last_success_at: ago(d * DAY) }));
    for (const order of [[newest, middle, device(), oldest], [oldest, device(), middle, newest], [device(), middle, newest, oldest]]) {
      expect(lastReceipt(order)).toBe(newest.last_success_at);
    }
  });
  it('orders timestamps as Postgres returns them, with and without a fraction', () => {
    const whole = device({ last_success_at: '2026-12-17T08:00:00+00:00' });
    const fraction = device({ last_success_at: '2026-12-17T08:00:00.12+00:00' });
    const finer = device({ last_success_at: '2026-12-17T08:00:00.123+00:00' });
    expect(lastReceipt([fraction, finer, whole])).toBe(finer.last_success_at);
    expect(lastReceipt([fraction, whole])).toBe(fraction.last_success_at);
  });
});
