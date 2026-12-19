// @vitest-environment happy-dom
// Edge cases of the "without a break" rule. The basics (default 15 s, never loading, clear on
// stop, retry after a timeout) are in src/lib/__tests__/use-load-timeout.test.tsx.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLoadTimeout } from '@/lib/use-load-timeout';

interface Props { loading: boolean; ms?: number; resetKey?: unknown }

/** Mounts the hook and records what every render returned, not only the last one. */
function mount(initialProps: Props) {
  const seen: boolean[] = [];
  const hook = renderHook(({ loading, ms = 1000, resetKey }: Props) => {
    const value = useLoadTimeout(loading, ms, resetKey);
    seen.push(value);
    return value;
  }, { initialProps });
  return { ...hook, seen };
}

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useLoadTimeout edge cases', () => {
  it('times out a load that never ends, and stays timed out', () => {
    const { result } = mount({ loading: true });
    advance(1000);
    expect(result.current).toBe(true);
    advance(60_000);
    expect(result.current).toBe(true);
  });

  it('counts from when loading starts, not from mount', () => {
    const { result, rerender } = mount({ loading: false });
    advance(5000);
    rerender({ loading: true });
    advance(999);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it('never times out when the data arrives just in time', () => {
    const { rerender, seen } = mount({ loading: true });
    advance(999);
    rerender({ loading: false });
    advance(60_000);
    expect(seen).not.toContain(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not add up two short loads', () => {
    const { result, rerender } = mount({ loading: true });
    advance(900);
    rerender({ loading: false });
    rerender({ loading: true });
    advance(999);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it('a new load after a timeout never renders the old timeout', () => {
    const { rerender, seen } = mount({ loading: true });
    advance(1000);
    rerender({ loading: false });
    seen.length = 0;
    rerender({ loading: true });
    advance(999);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(true);
  });

  it('re-rendering with the same arguments does not restart the clock', () => {
    const { result, rerender } = mount({ loading: true, resetKey: 'a' });
    advance(600);
    rerender({ loading: true, resetKey: 'a' });
    advance(399);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it('a retry in the middle of the wait restarts the clock and drops the old timer', () => {
    const { result, rerender } = mount({ loading: true, resetKey: 0 });
    advance(900);
    rerender({ loading: true, resetKey: 1 });
    expect(vi.getTimerCount()).toBe(1);
    advance(999);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it('changing ms restarts the wait with the new length', () => {
    const { result, rerender } = mount({ loading: true, ms: 1000 });
    advance(900);
    rerender({ loading: true, ms: 3000 });
    advance(2999);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it('ms = 0 still waits for a tick instead of timing out on the first render', () => {
    const { result, seen } = mount({ loading: true, ms: 0 });
    expect(seen).not.toContain(true);
    advance(0);
    expect(result.current).toBe(true);
  });

  it('leaves no timer behind on unmount', () => {
    const { unmount } = mount({ loading: true });
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('two loads on one screen time out independently', () => {
    const fast = mount({ loading: true, ms: 1000 });
    const slow = mount({ loading: true, ms: 2000 });
    advance(1000);
    expect(fast.result.current).toBe(true);
    expect(slow.result.current).toBe(false);
    advance(1000);
    expect(slow.result.current).toBe(true);
  });
});
