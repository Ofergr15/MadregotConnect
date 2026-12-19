import { afterEach, describe, expect, it, vi } from 'vitest';
import { pool } from '@/lib/photos/pool';

/**
 * lib/photos/pool (#255, Sentry MADREGOT-WEB-A): the photo cron's fan-outs run through it.
 * Same calls, same results in order; never more than n at once; workers ramped apart.
 */
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => { vi.useRealTimers(); });

describe('pool', () => {
  it('every item once, results in order, at most n in flight', async () => {
    let inFlight = 0, peak = 0;
    const seen: number[] = [];
    const items = Array.from({ length: 64 }, (_, i) => i);
    const out = await pool(items, 8, async (x) => {
      inFlight++; peak = Math.max(peak, inFlight); seen.push(x);
      await tick(x % 3);
      inFlight--;
      return x * 2;
    });
    expect(out).toEqual(items.map((x) => x * 2));
    expect(seen.sort((a, b) => a - b)).toEqual(items);
    expect(peak).toBe(8);
  });

  it('fewer items than n, and none', async () => {
    expect(await pool([1, 2], 12, async (x) => x + 1)).toEqual([2, 3]);
    const fn = vi.fn(async () => 1);
    expect(await pool([], 8, fn)).toEqual([]);
    expect(fn).not.toHaveBeenCalled();
  });

  it('a rejection still lets every other item run, then rejects with the first error', async () => {
    const ran: number[] = [];
    const p = pool([0, 1, 2, 3, 4, 5], 2, async (x) => {
      ran.push(x);
      await tick(1);
      if (x === 1) throw new Error('first');
      if (x === 4) throw new Error('second');
      return x;
    });
    await expect(p).rejects.toThrow('first');
    expect(ran.sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('rampMs: workers start rampMs apart, not in the same millisecond', async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    const t0 = Date.now();
    const p = pool(Array.from({ length: 12 }, (_, i) => i), 12, async () => { starts.push(Date.now() - t0); await new Promise((r) => setTimeout(r, 1000)); }, 25);
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    expect(starts).toEqual(Array.from({ length: 12 }, (_, i) => i * 25));
  });

  it('rampMs 0 (default) starts every worker at once', async () => {
    let started = 0;
    const p = pool([1, 2, 3, 4], 4, async () => { started++; await tick(5); });
    expect(started).toBe(4);
    await p;
  });
});
