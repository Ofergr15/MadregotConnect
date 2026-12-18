import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '@/lib/version';

/**
 * The exits of a page, driven end to end: what `pagehide` / `visibilitychange`
 * actually leave on the device, and what the NEXT page then restores. The rules for
 * a single load and a single debounced write are in swrPersist.test.ts.
 *
 * A real (fake) Storage class, not a three-method object, so lib/view-as-person runs
 * for real: its overlay is what changes the identity under a live page.
 */

const STORAGE_KEY = 'mc_swr_cache_v1';
const OLD_RELEASE = '0.0.1-old';

let win: EventTarget & Record<string, unknown>;
let doc: EventTarget & { visibilityState: string };
let local: Storage;
let session: Storage;

/** A fresh document: new modules and new listeners, over the same device storage. */
async function openPage() {
  vi.resetModules();
  win = Object.assign(new EventTarget(), {
    localStorage: local,
    sessionStorage: session,
    fetch: vi.fn(),
    // A navigation fires pagehide on the page being left, as browsers do.
    location: { pathname: '/feed', search: '', assign: () => void leavePage(), reload: () => void leavePage() },
  }) as unknown as typeof win;
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const persist = await import('@/lib/swr-persist');
  const viewAs = await import('@/lib/view-as-person');
  return { ...persist, ...viewAs };
}

function leavePage() {
  win.dispatchEvent(new Event('pagehide'));
}

function written(): { v: string; id: string; e: [string, unknown][] } | null {
  const raw = local.getItem(STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}

function seed(entries: unknown[], over: { v?: string; id?: string } = {}) {
  local.setItem(STORAGE_KEY, JSON.stringify({ v: APP_VERSION, id: 'a1|', e: entries, ...over }));
}

beforeEach(() => {
  vi.useFakeTimers();
  // Declared per test: the view-as overlay patches this prototype.
  class FakeStorage {
    #items = new Map<string, string>();
    getItem(k: string) { return this.#items.get(k) ?? null; }
    setItem(k: string, v: string) { this.#items.set(k, String(v)); }
    removeItem(k: string) { this.#items.delete(k); }
  }
  local = new FakeStorage() as unknown as Storage;
  session = new FakeStorage() as unknown as Storage;
  vi.stubGlobal('Storage', FakeStorage);
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', session);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('neverPersisted', () => {
  it.each([
    '/api/admin/leads',
    '/api/admin/leads/lead-1?tab=notes',
    '/api/pain-reports?athleteId=a1',
    '/api/workout-feedback',
    '/api/feedback-prompts',
  ])('keeps %s off the device', async (key) => {
    const { neverPersisted } = await openPage();
    expect(neverPersisted(key)).toBe(true);
  });

  it.each(['/api/feed', '/api/auth/me', '/api/feedback', ''])('allows %j', async (key) => {
    const { neverPersisted } = await openPage();
    expect(neverPersisted(key)).toBe(false);
  });

  it('never blocks a key the first paint after a release depends on', async () => {
    const { CROSS_RELEASE_KEYS, neverPersisted } = await openPage();
    expect(CROSS_RELEASE_KEYS.filter(neverPersisted)).toEqual([]);
  });
});

describe('leaving the page', () => {
  it('saves on pagehide without waiting for the debounce, and the next page restores it', async () => {
    local.setItem('athlete_id', 'a1');
    const first = await openPage();
    first.persistedCacheProvider().set('/api/feed', { data: { items: [1] } });
    leavePage();

    const next = await openPage();
    expect(next.persistedCacheProvider().get('/api/feed')).toEqual({ data: { items: [1] } });
  });

  it('saves when the app goes to the background, but not when it comes back', async () => {
    local.setItem('athlete_id', 'a1');
    const page = await openPage();
    page.persistedCacheProvider().set('/api/feed', { data: 1 });

    doc.dispatchEvent(new Event('visibilitychange'));
    expect(written()).toBeNull();

    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(written()?.e).toEqual([['/api/feed', 1]]);
  });

  it('writes nothing back after a sign-out', async () => {
    local.setItem('athlete_id', 'a1');
    const page = await openPage();
    page.persistedCacheProvider().set('/api/feed', { data: { items: ['a1 run'] } });
    local.removeItem('athlete_id');
    page.clearPersistedSWRCache();
    leavePage();

    expect(written()).toBeNull();
  });

  it('leaves out private routes, SWR internals and data that cannot be serialized', async () => {
    local.setItem('athlete_id', 'a1');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;

    cache.set('/api/pain-reports', { data: { where: 'knee' } });
    cache.set('$inf$/api/feed', { data: [1] });
    cache.set('/api/cycle', { data: cycle });
    cache.set('/api/function', { data: () => 1 });
    cache.set('/api/null', { data: null });
    leavePage();

    // `null` is a real answer ("nothing today") and is kept.
    expect(written()?.e).toEqual([['/api/null', null]]);
    // Off the disk only: the screens still have it in memory.
    expect(cache.get('/api/pain-reports')).toEqual({ data: { where: 'knee' } });
  });

  it('drops a deleted key from the device too', async () => {
    local.setItem('athlete_id', 'a1');
    seed([['/api/a', 1], ['/api/b', 2]]);
    const page = await openPage();
    page.persistedCacheProvider().delete('/api/a');
    vi.advanceTimersByTime(2000);

    expect(written()?.e).toEqual([['/api/b', 2]]);
  });
});

describe('the identity changes while the page is open', () => {
  const runner = { id: 'b2', name: 'Synthetic Runner', tag: 'runner' } as never;

  it("never hands the admin's own data to the person they start viewing as", async () => {
    local.setItem('athlete_id', 'a1');
    local.setItem('coach_email', 'admin@example.test');
    const page = await openPage();
    page.persistedCacheProvider().set('/api/dashboard/weekly', { data: { owner: 'a1' } });
    page.startViewingAs(runner);

    const next = await openPage();
    expect(next.persistedCacheProvider().get('/api/dashboard/weekly')).toBeUndefined();
  });

  it("never hands the viewed person's data back to the admin when the view ends", async () => {
    local.setItem('athlete_id', 'a1');
    const admin = await openPage();
    admin.startViewingAs(runner);
    const viewing = await openPage();
    viewing.persistedCacheProvider().set('/api/dashboard/weekly', { data: { owner: 'b2' } });
    viewing.stopViewingAs();

    const next = await openPage();
    expect(next.persistedCacheProvider().get('/api/dashboard/weekly')).toBeUndefined();
  });

  it('refuses a second account signed in over the first, even via a signed-out moment', async () => {
    local.setItem('athlete_id', 'a1');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    cache.set('/api/feed', { data: { items: ['a1 run'] } });
    local.removeItem('athlete_id');
    vi.advanceTimersByTime(2000);

    local.setItem('athlete_id', 'b2');
    cache.set('/api/groups', { data: [] });
    vi.advanceTimersByTime(2000);
    expect(written()).toBeNull();
  });

  it('keeps saving when the same person only gains their second key', async () => {
    // The feed page fills in coach_email for staff after /api/auth/me answers.
    local.setItem('athlete_id', 'a1');
    const page = await openPage();
    page.persistedCacheProvider().set('/api/feed', { data: 1 });
    local.setItem('coach_email', 'coach@example.test');
    leavePage();

    expect(written()).toEqual({ v: APP_VERSION, id: 'a1|coach@example.test', e: [['/api/feed', 1]] });
  });
});

describe('dropOlderReleaseCache', () => {
  it('does nothing when the cache came from this release', async () => {
    local.setItem('athlete_id', 'a1');
    seed([['/api/feed', 1]]);
    const page = await openPage();
    page.persistedCacheProvider();

    expect(page.dropOlderReleaseCache()).toBe(false);
    expect(written()?.e).toEqual([['/api/feed', 1]]);
  });

  it('drops an older release, and the reload that follows does not write it back', async () => {
    local.setItem('athlete_id', 'a1');
    seed([['/api/feed', { oldShape: true }]], { v: OLD_RELEASE });
    const page = await openPage();
    page.persistedCacheProvider();

    expect(page.dropOlderReleaseCache()).toBe(true);
    window.location.reload();

    const next = await openPage();
    expect(next.persistedCacheProvider().get('/api/feed')).toBeUndefined();
  });

  it('answers once per tab, so a real bug cannot loop', async () => {
    local.setItem('athlete_id', 'a1');
    for (const expected of [true, false]) {
      seed([['/api/feed', 1]], { v: OLD_RELEASE });
      const page = await openPage();
      page.persistedCacheProvider();
      expect(page.dropOlderReleaseCache()).toBe(expected);
    }
  });

  it('answers false when sessionStorage is refused: it could not promise "once"', async () => {
    local.setItem('athlete_id', 'a1');
    seed([['/api/feed', 1]], { v: OLD_RELEASE });
    const page = await openPage();
    page.persistedCacheProvider();
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('SecurityError'); } });

    expect(page.dropOlderReleaseCache()).toBe(false);
  });
});

describe('a browser or a server without usable storage', () => {
  it('is a plain in-memory cache on the server', async () => {
    const page = await openPage();
    vi.stubGlobal('window', undefined);
    const cache = page.persistedCacheProvider();
    cache.set('/api/feed', { data: 1 });

    expect(cache.get('/api/feed')).toEqual({ data: 1 });
    expect(page.dropOlderReleaseCache()).toBe(false);
  });

  it('works in memory when every localStorage call throws', async () => {
    const page = await openPage();
    const refuse = () => { throw new Error('SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse });
    const cache = page.persistedCacheProvider();
    cache.set('/api/feed', { data: 1 });

    expect(() => leavePage()).not.toThrow();
    expect(cache.get('/api/feed')).toEqual({ data: 1 });
  });

  it.each([
    ['entries that are not a list', { v: APP_VERSION, id: 'a1|', e: {} }],
    ['a null blob', null],
    ['a broken entry', { v: APP_VERSION, id: 'a1|', e: [null] }],
  ])('deletes a blob with %s', async (_name, blob) => {
    local.setItem('athlete_id', 'a1');
    local.setItem(STORAGE_KEY, JSON.stringify(blob));
    const page = await openPage();

    expect(() => page.persistedCacheProvider()).not.toThrow();
    expect(written()).toBeNull();
  });
});
