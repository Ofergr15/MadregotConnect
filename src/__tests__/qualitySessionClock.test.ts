import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readClock } from '@/lib/quality-session/clock';

function fakeStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    has: (k: string) => m.has(k),
  };
}

const KEY = 'mc-quality-at';

function stub(search: string, storage: ReturnType<typeof fakeStorage> | null) {
  vi.stubGlobal('window', { location: { search } });
  if (storage) vi.stubGlobal('sessionStorage', storage);
  else vi.stubGlobal('sessionStorage', {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  // 2026-12-16 10:30 UTC = 12:30 in Israel (UTC+2)
  vi.setSystemTime(new Date('2026-12-16T10:30:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('readClock', () => {
  it('reads the real Israel clock when there is no window', () => {
    vi.stubGlobal('window', undefined);
    expect(readClock()).toEqual({ date: '2026-12-16', minutes: 12 * 60 + 30, travelling: false });
  });

  it('reads the real clock when nothing is set', () => {
    stub('', fakeStorage());
    expect(readClock()).toMatchObject({ date: '2026-12-16', travelling: false });
  });

  it('?at= sets the moment, remembers it for the tab, and flags travelling', () => {
    const s = fakeStorage();
    stub('?at=2026-12-20T07:05', s);
    expect(readClock()).toEqual({ date: '2026-12-20', minutes: 7 * 60 + 5, travelling: true });
    expect(s.getItem(KEY)).toBe('2026-12-20T07:05');
    // a later page without the param keeps the travelled moment
    stub('', s);
    expect(readClock()).toMatchObject({ date: '2026-12-20', travelling: true });
  });

  it('?at=off clears a stored moment', () => {
    const s = fakeStorage({ [KEY]: '2026-12-20T07:05' });
    stub('?at=off', s);
    expect(readClock().travelling).toBe(false);
    expect(s.has(KEY)).toBe(false);
  });

  it('ignores a malformed or out-of-range ?at= and stores nothing', () => {
    for (const bad of ['garbage', '2026-12-20T25:00', '2026-12-20T07:60']) {
      const s = fakeStorage();
      stub(`?at=${encodeURIComponent(bad)}`, s);
      expect(readClock().travelling).toBe(false);
      expect(s.has(KEY)).toBe(false);
    }
  });

  it('falls back to the real clock when storage is blocked', () => {
    stub('?at=2026-12-20T07:05', null);
    expect(readClock()).toMatchObject({ date: '2026-12-16', travelling: false });
  });
});
