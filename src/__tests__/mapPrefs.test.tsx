// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { MAP_PREFS_DEFAULTS, useMapPrefs } from '@/lib/mapPrefs';

const KEY = 'madregot:map-prefs';

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('useMapPrefs', () => {
  it('starts on the defaults when nothing is stored', () => {
    const { result } = renderHook(() => useMapPrefs());
    expect(result.current[0]).toEqual(MAP_PREFS_DEFAULTS);
  });

  it('restores a stored value after mount', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ paceColors: true }));
    const { result } = renderHook(() => useMapPrefs());
    expect(result.current[0].paceColors).toBe(true);
  });

  it('falls back to defaults on corrupt or null JSON', () => {
    window.localStorage.setItem(KEY, '{not json');
    expect(renderHook(() => useMapPrefs()).result.current[0]).toEqual(MAP_PREFS_DEFAULTS);
    window.localStorage.setItem(KEY, 'null');
    expect(renderHook(() => useMapPrefs()).result.current[0]).toEqual(MAP_PREFS_DEFAULTS);
  });

  it('coerces a non-boolean stored value', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ paceColors: 'yes' }));
    expect(renderHook(() => useMapPrefs()).result.current[0].paceColors).toBe(true);
    window.localStorage.setItem(KEY, JSON.stringify({ paceColors: 0 }));
    expect(renderHook(() => useMapPrefs()).result.current[0].paceColors).toBe(false);
  });

  it('persists a patch and keeps every mounted consumer in step', () => {
    const a = renderHook(() => useMapPrefs());
    const b = renderHook(() => useMapPrefs());
    act(() => a.result.current[1]({ paceColors: true }));
    expect(a.result.current[0].paceColors).toBe(true);
    expect(b.result.current[0].paceColors).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ paceColors: true });
  });

  it('still updates the screen when storage cannot be written', () => {
    const { result } = renderHook(() => useMapPrefs());
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    act(() => result.current[1]({ paceColors: true }));
    expect(result.current[0].paceColors).toBe(true);
  });

  it('follows a change made in another tab (storage event)', () => {
    const { result } = renderHook(() => useMapPrefs());
    act(() => {
      window.localStorage.setItem(KEY, JSON.stringify({ paceColors: true }));
      window.dispatchEvent(new Event('storage'));
    });
    expect(result.current[0].paceColors).toBe(true);
  });
});
