import { onTestFinished, vi } from 'vitest';

/**
 * Runs `work` on a clock that jumps to the next waiting timer whenever the work stands still, so a real time limit
 * costs a test nothing. `ms` is how long the work took on that clock, exactly: a test about a limit says with it that
 * nothing ended before the limit, and that it did end at it.
 *
 * Moves Date, setTimeout and AbortSignal.timeout. A test that already had a fixed Date gets it back, later by `ms`;
 * any other gets the real clock back. Only for work on stand-ins: with a real file, import or network call under way
 * the clock would run ahead of it, so load those first.
 */
export async function onMovedClock<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const fixed = vi.isFakeTimers();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms);
    return c.signal;
  });
  let over = false;
  onTestFinished(() => { over = true; });
  const t0 = Date.now();
  let ms = 0;
  try {
    const run = work().finally(() => { over = true; ms = Date.now() - t0; });
    run.catch(() => {});
    while (!over) {
      // The work first gets every turn it can use without the clock.
      for (let i = 0; i < 5 && !over; i++) await new Promise((r) => { setImmediate(r); });
      if (!over && vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
    }
    return { value: await run, ms };
  } finally {
    limit.mockRestore();
    if (fixed) vi.useFakeTimers({ toFake: ['Date'] }); else vi.useRealTimers();
  }
}
