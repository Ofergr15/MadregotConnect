import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// screenOf itself is covered by screenKeysScreenOf.test.ts; this file is the store.

const STORE = 'mc_screen_keys_v1';
const DAY = 86_400_000;
const UUID = '123e4567-e89b-12d3-a456-426614174000';
const OTHER_UUID = '923e4567-e89b-12d3-a456-426614174000';

let disk: Map<string, string>;
let location: { pathname: string };

/** A fresh module = a fresh app start: the in-memory copy is gone, the disk stays. */
async function load() {
  vi.resetModules();
  return import('@/lib/screen-keys');
}

const saved = () => JSON.parse(disk.get(STORE) ?? 'null');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-10T08:00:00Z'));
  disk = new Map([['athlete_id', 'athlete-1']]);
  location = { pathname: '/feed' };
  vi.stubGlobal('window', { location });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => void disk.set(k, v),
    removeItem: (k: string) => void disk.delete(k),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('recordScreenKey / keysForScreen', () => {
  it('returns the keys of that screen only, newest first', async () => {
    const m = await load();
    m.recordScreenKey('/api/a');
    vi.advanceTimersByTime(1);
    m.recordScreenKey('/api/b');
    vi.advanceTimersByTime(1);
    m.recordScreenKey('/api/a'); // asked for again: moves to the front, no duplicate
    location.pathname = '/dashboard';
    m.recordScreenKey('/api/c');

    expect(m.keysForScreen('/feed')).toEqual(['/api/a', '/api/b']);
    expect(m.keysForScreen('/dashboard/?tab=1')).toEqual(['/api/c']);
    expect(m.keysForScreen('/never-opened')).toEqual([]);
  });

  it('does not learn a trainee\'s page opened by somebody else, and learns one\'s own', async () => {
    const m = await load();
    m.recordScreenKey('/api/academy/me?athleteId=athlete-2');
    m.recordScreenKey('/api/academy/me?athleteId=athlete-1&weekStart=2026-01-04');
    expect(m.keysForScreen('/feed')).toEqual(['/api/academy/me?athleteId=athlete-1&weekStart=2026-01-04']);
  });

  it('shares one entry between the ids of a dynamic screen', async () => {
    const m = await load();
    location.pathname = `/teammate/${UUID}`;
    m.recordScreenKey('/api/a');
    expect(m.keysForScreen(`/teammate/${OTHER_UUID}`)).toEqual(['/api/a']);
  });

  it('ignores keys that are not our API', async () => {
    const m = await load();
    m.recordScreenKey('https://example.com/api/a');
    m.recordScreenKey('local-key');
    expect(m.keysForScreen('/feed')).toEqual([]);
  });

  it('does nothing on the server', async () => {
    const m = await load();
    vi.stubGlobal('window', undefined);
    m.recordScreenKey('/api/a');
    expect(m.keysForScreen('/feed')).toEqual([]);
  });

  it('keeps the 16 newest keys of a screen', async () => {
    const m = await load();
    for (let i = 0; i < 20; i++) {
      m.recordScreenKey(`/api/k${i}`);
      vi.advanceTimersByTime(1);
    }
    expect(m.keysForScreen('/feed')).toEqual(Array.from({ length: 16 }, (_, i) => `/api/k${19 - i}`));
  });

  it('drops a key once it has not been seen for 7 days', async () => {
    const m = await load();
    m.recordScreenKey('/api/old');
    vi.advanceTimersByTime(7 * DAY - 1);
    expect(m.keysForScreen('/feed')).toEqual(['/api/old']);
    m.recordScreenKey('/api/new');
    vi.advanceTimersByTime(1);
    expect(m.keysForScreen('/feed')).toEqual(['/api/new']);
  });
});

describe('countScreenVisit / topScreens', () => {
  it('orders screens by visits and honours the limit', async () => {
    const m = await load();
    ['/a', '/b', '/b', '/c', '/c', '/c'].forEach((p) => m.countScreenVisit(p));
    expect(m.topScreens(5)).toEqual(['/c', '/b', '/a']);
    expect(m.topScreens(2)).toEqual(['/c', '/b']);
    expect(m.topScreens(0)).toEqual([]);
  });

  it('leaves dynamic screens out without letting them use up the limit', async () => {
    const m = await load();
    const run = `/teammate/${UUID}`;
    [run, run, run, '/a', '/a', '/b'].forEach((p) => m.countScreenVisit(p));
    expect(m.topScreens(2)).toEqual(['/a', '/b']);
  });

  it('at the 30-screen cap drops the least opened one, never the one just opened', async () => {
    const m = await load();
    for (let i = 0; i < 30; i++) {
      m.countScreenVisit(`/s${i}`);
      if (i !== 7) m.countScreenVisit(`/s${i}`);
    }
    location.pathname = '/new';
    m.recordScreenKey('/api/new');
    m.countScreenVisit('/new');

    const screens = m.topScreens(100);
    expect(screens).toHaveLength(30);
    expect(screens).toContain('/new');
    expect(screens).not.toContain('/s7');
    expect(m.keysForScreen('/new')).toEqual(['/api/new']);
  });
});

describe('persistence and identity', () => {
  it('writes once, 2 seconds after the first change, and survives a restart', async () => {
    const m = await load();
    m.recordScreenKey('/api/a');
    vi.advanceTimersByTime(1999);
    expect(saved()).toBeNull();
    m.countScreenVisit('/feed');
    vi.advanceTimersByTime(1);
    expect(saved()).toMatchObject({ id: 'athlete-1', s: { '/feed': { n: 1 } } });

    const next = await load();
    expect(next.keysForScreen('/feed')).toEqual(['/api/a']);
    expect(next.topScreens(5)).toEqual(['/feed']);
  });

  it('learns and stores nothing while signed out', async () => {
    disk.delete('athlete_id');
    const m = await load();
    m.recordScreenKey('/api/a');
    m.countScreenVisit('/feed');
    vi.runAllTimers();
    expect(m.keysForScreen('/feed')).toEqual([]);
    expect(m.topScreens(5)).toEqual([]);
    expect(saved()).toBeNull();
  });

  it('falls back to coach_email as the identity', async () => {
    disk.delete('athlete_id');
    disk.set('coach_email', 'coach@example.com');
    const m = await load();
    m.countScreenVisit('/feed');
    vi.runAllTimers();
    expect(saved().id).toBe('coach@example.com');
  });

  it('never shows one person the screens of another, in memory or from disk', async () => {
    const m = await load();
    m.recordScreenKey('/api/a');
    vi.runAllTimers();
    expect(saved()).not.toBeNull();
    disk.set('athlete_id', 'athlete-2');
    expect(m.keysForScreen('/feed')).toEqual([]);
    expect((await load()).keysForScreen('/feed')).toEqual([]);
  });

  it('starts empty on a corrupt store', async () => {
    disk.set(STORE, '{not json');
    const m = await load();
    expect(m.keysForScreen('/feed')).toEqual([]);
    m.recordScreenKey('/api/a');
    expect(m.keysForScreen('/feed')).toEqual(['/api/a']);
  });

  it('survives storage that throws', async () => {
    const boom = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: boom, setItem: boom, removeItem: boom });
    const m = await load();
    expect(() => {
      m.recordScreenKey('/api/a');
      m.countScreenVisit('/feed');
      m.clearScreenKeys();
      vi.runAllTimers();
    }).not.toThrow();
    expect(m.topScreens(5)).toEqual([]);
  });

  it('keeps working in memory when the disk is full', async () => {
    const m = await load();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => disk.get(k) ?? null,
      setItem: () => { throw new Error('QuotaExceededError'); },
    });
    m.recordScreenKey('/api/a');
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(m.keysForScreen('/feed')).toEqual(['/api/a']);
  });

  it('clearScreenKeys forgets memory and disk, and a pending write does not bring it back', async () => {
    const m = await load();
    m.recordScreenKey('/api/a');
    vi.advanceTimersByTime(2000);
    expect(saved()).not.toBeNull();
    m.recordScreenKey('/api/b'); // write pending
    m.clearScreenKeys();
    vi.runAllTimers();
    expect(saved()).toBeNull();
    expect(m.keysForScreen('/feed')).toEqual([]);
  });
});
