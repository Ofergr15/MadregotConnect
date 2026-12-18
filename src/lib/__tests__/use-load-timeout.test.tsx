// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLoadTimeout } from '@/lib/use-load-timeout';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useLoadTimeout', () => {
  it('is false while loading is still young and true once ms have passed', () => {
    const { result } = renderHook(() => useLoadTimeout(true, 1000));
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(999); });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toBe(true);
  });

  it('defaults to 15 seconds', () => {
    const { result } = renderHook(() => useLoadTimeout(true));
    act(() => { vi.advanceTimersByTime(14_999); });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toBe(true);
  });

  it('never fires when nothing is loading', () => {
    const { result } = renderHook(() => useLoadTimeout(false, 1000));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current).toBe(false);
  });

  it('clears the moment loading stops', () => {
    const { result, rerender } = renderHook(({ loading }) => useLoadTimeout(loading, 1000), { initialProps: { loading: true } });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(true);
    rerender({ loading: false });
    expect(result.current).toBe(false);
  });

  it('a retry (new resetKey) restarts the clock', () => {
    const { result, rerender } = renderHook(({ key }) => useLoadTimeout(true, 1000, key), { initialProps: { key: 0 } });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(true);
    rerender({ key: 1 });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(true);
  });

  it('does not fire after unmount', () => {
    const spy = vi.spyOn(globalThis, 'clearTimeout');
    const { unmount } = renderHook(() => useLoadTimeout(true, 1000));
    unmount();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
