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
    '/api/health-declaration?locale=he',
    '/api/admin/health-declaration/a1',
    '/api/coach/health-declaration',
    '/api/academy/coach-today?coachId=c1',
    '/api/academy/candidates',
    '/api/academy/registrations',
    '/api/academy/migration',
    '/api/admin/people',
    '/api/admin/entry-queue',
    '/api/admin/registrations?status=all',
    '/api/admin/roles',
    '/api/admin/users',
    '/api/athletes',
    '/api/athletes?coach_id=c1',
  ])('keeps %s off the device', async (key) => {
    const { neverPersisted } = await openPage();
    expect(neverPersisted(key)).toBe(true);
  });

  it('a trainee\'s page stays off the device for everybody but the trainee', async () => {
    const key = '/api/academy/me?athleteId=a1&weekStart=2026-12-27';
    localStorage.setItem('athlete_id', 'a1');
    const { neverPersisted } = await openPage();
    expect(neverPersisted(key)).toBe(false);
    localStorage.setItem('athlete_id', 'coach-1');
    expect(neverPersisted(key)).toBe(true);
    localStorage.removeItem('athlete_id'); // known by the email alone
    expect(neverPersisted(key)).toBe(true);
    expect(neverPersisted('/api/academy/members?weekStart=2026-12-27')).toBe(false);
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

  it('once per release, not once per tab: the installed app keeps one tab across deploys (Sentry WEB-J/E)', async () => {
    local.setItem('athlete_id', 'a1');
    // The tab already dropped an older cache under an earlier release (or under the old '1' flag).
    for (const earlier of [OLD_RELEASE, '1']) {
      session.setItem('mc_swr_dropped', earlier);
      seed([['/api/feed/pinned', { items: { oldShape: true } }]], { v: OLD_RELEASE });
      const page = await openPage();
      page.persistedCacheProvider();
      expect(page.dropOlderReleaseCache()).toBe(true);
      // …and still only once in this release.
      seed([['/api/feed/pinned', 1]], { v: OLD_RELEASE });
      const again = await openPage();
      again.persistedCacheProvider();
      expect(again.dropOlderReleaseCache()).toBe(false);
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

/**
 * Issue #291: the identity and release rules, end to end, as a privacy matrix. One
 * person's club data must never paint on another person's screen; each case below is
 * a way the stored blob and the browser's current identity can disagree.
 */
describe('identity and release guarantees (#291)', () => {
  const runner = { id: 'b2', name: 'Synthetic Runner', tag: 'runner' } as never;

  describe('a stored cache whose identity does not match is deleted and never served', () => {
    it.each([
      ['another athlete', 'a1|', { athlete_id: 'a2' }],
      ['another coach (email-only sign-in)', '|coach1@example.test', { coach_email: 'coach2@example.test' }],
      ['the same athlete under another coach email', 'a1|coach1@example.test', { athlete_id: 'a1', coach_email: 'coach2@example.test' }],
      ['the same email but another athlete', 'a1|coach@example.test', { athlete_id: 'a2', coach_email: 'coach@example.test' }],
      ['an athlete id where an email was stored', '|a1', { athlete_id: 'a1' }],
      ['a fuller identity than the one signed in now', 'a1|coach@example.test', { athlete_id: 'a1' }],
      ['a view-as cache read by the admin themself', 'a1||as:b2', { athlete_id: 'a1' }],
      ['a blob with no identity at all', '', { athlete_id: 'a1' }],
    ])('%s', async (_name, storedId, keys) => {
      for (const [k, v] of Object.entries(keys)) local.setItem(k, v);
      seed([['/api/dashboard/weekly', { owner: 'someone else' }]], { id: storedId });
      const page = await openPage();
      const cache = page.persistedCacheProvider();

      expect(cache.get('/api/dashboard/weekly')).toBeUndefined();
      expect(local.getItem(STORAGE_KEY)).toBeNull();
      // And the next page does not get it back from anywhere either.
      leavePage();
      const next = await openPage();
      expect(next.persistedCacheProvider().get('/api/dashboard/weekly')).toBeUndefined();
    });

    it('applies to an older release just the same', async () => {
      local.setItem('athlete_id', 'a2');
      seed([['/api/auth/me', { role: 'admin' }]], { id: 'a1|', v: OLD_RELEASE });
      const page = await openPage();

      expect(page.persistedCacheProvider().get('/api/auth/me')).toBeUndefined();
      expect(local.getItem(STORAGE_KEY)).toBeNull();
    });
  });

  describe('a matching identity and release is restored', () => {
    it.each([
      ['an athlete', 'a1|', { athlete_id: 'a1' }],
      ['an email-only coach', '|coach@example.test', { coach_email: 'coach@example.test' }],
      ['an athlete who is also staff', 'a1|coach@example.test', { athlete_id: 'a1', coach_email: 'coach@example.test' }],
    ])('%s', async (_name, storedId, keys) => {
      for (const [k, v] of Object.entries(keys)) local.setItem(k, v);
      seed([['/api/feed', { items: ['mine'] }], ['/api/groups', []]], { id: storedId });
      const page = await openPage();
      const cache = page.persistedCacheProvider();

      expect(cache.get('/api/feed')).toEqual({ data: { items: ['mine'] } });
      expect(cache.get('/api/groups')).toEqual({ data: [] });
      expect(page.dropOlderReleaseCache()).toBe(false);
    });

    it('restores what was fetched while viewing as somebody only into that same view', async () => {
      local.setItem('athlete_id', 'a1');
      const admin = await openPage();
      admin.startViewingAs(runner);
      const viewing = await openPage();
      viewing.persistedCacheProvider().set('/api/feed', { data: { owner: 'b2' } });
      leavePage();
      expect(written()?.id).toMatch(/\|as:b2$/);

      const again = await openPage();
      expect(again.persistedCacheProvider().get('/api/feed')).toEqual({ data: { owner: 'b2' } });
      again.stopViewingAs();
      const adminAgain = await openPage();
      expect(adminAgain.persistedCacheProvider().get('/api/feed')).toBeUndefined();
    });
  });

  describe('an APP_VERSION change', () => {
    // The brief for #291 says "drops the cache". Since 2026-10-20 it deliberately does
    // not on load (several releases a day left every open empty); it is restored and
    // flagged, and dropped the moment a screen fails to read it. These pin that.
    it('is restored for the same person, flagged as an older release', async () => {
      local.setItem('athlete_id', 'a1');
      seed([['/api/feed', { items: [1] }]], { v: OLD_RELEASE });
      const page = await openPage();

      expect(page.persistedCacheProvider().get('/api/feed')).toEqual({ data: { items: [1] } });
      expect(page.dropOlderReleaseCache()).toBe(true);
      expect(local.getItem(STORAGE_KEY)).toBeNull();
    });

    it('once dropped, is not written back by the debounce either', async () => {
      local.setItem('athlete_id', 'a1');
      seed([['/api/feed', { oldShape: true }]], { v: OLD_RELEASE });
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      page.dropOlderReleaseCache();
      cache.set('/api/groups', { data: [] });
      vi.advanceTimersByTime(2000);

      expect(written()).toBeNull();
    });

    it('is rewritten under this release by the next save when nothing broke', async () => {
      local.setItem('athlete_id', 'a1');
      seed([['/api/feed', 1]], { v: OLD_RELEASE });
      const page = await openPage();
      page.persistedCacheProvider();
      leavePage();

      expect(written()).toEqual({ v: APP_VERSION, id: 'a1|', e: [['/api/feed', 1]] });
    });
  });

  describe('corrupt or partial JSON', () => {
    it.each([
      ['truncated mid-write', `{"v":"${APP_VERSION}","id":"a1|","e":[["/api/feed",{"items":[`],
      ['empty object', '{}'],
      ['a bare number', '42'],
      ['a bare string', '"a1|"'],
      ['an array', '[["/api/feed",1]]'],
      ['no entries', JSON.stringify({ v: APP_VERSION, id: 'a1|' })],
      ['a null entry among good ones', JSON.stringify({ v: APP_VERSION, id: 'a1|', e: [['/api/feed', 1], null] })],
    ])('%s: deleted, the app still starts', async (_name, raw) => {
      local.setItem('athlete_id', 'a1');
      local.setItem(STORAGE_KEY, raw);
      const page = await openPage();

      expect(() => page.persistedCacheProvider()).not.toThrow();
      expect(written()).toBeNull();
    });

    it('skips an entry whose key is not a string, keeping the rest', async () => {
      local.setItem('athlete_id', 'a1');
      seed([[7, 'bad'], ['/api/feed', 1]]);
      const page = await openPage();
      const cache = page.persistedCacheProvider();

      expect(cache.get('/api/feed')).toEqual({ data: 1 });
      expect(Array.from(cache.keys())).toEqual(['/api/feed']);
    });

    it('a blob missing its version is treated as an older release, not trusted as this one', async () => {
      local.setItem('athlete_id', 'a1');
      local.setItem(STORAGE_KEY, JSON.stringify({ id: 'a1|', e: [['/api/feed', 1]] }));
      const page = await openPage();
      page.persistedCacheProvider();

      expect(page.dropOlderReleaseCache()).toBe(true);
    });
  });

  describe('storage unavailable', () => {
    it('reading the identity throws: nothing is restored and nothing is written', async () => {
      local.setItem('athlete_id', 'a1');
      seed([['/api/feed', { items: ['a1 run'] }]]);
      const page = await openPage();
      const realSet = local.setItem.bind(local);
      const realRemove = local.removeItem.bind(local);
      const writes: string[] = [];
      vi.stubGlobal('localStorage', {
        getItem: () => { throw new Error('SecurityError'); },
        setItem: (k: string, v: string) => { writes.push(k); realSet(k, v); },
        removeItem: realRemove,
      });
      const cache = page.persistedCacheProvider();
      cache.set('/api/groups', { data: [] });
      leavePage();

      expect(cache.get('/api/feed')).toBeUndefined();
      expect(writes).toEqual([]);
    });

    it('the localStorage global itself is missing: memory-only, no throw', async () => {
      const page = await openPage();
      vi.stubGlobal('localStorage', undefined);
      const cache = page.persistedCacheProvider();
      cache.set('/api/feed', { data: 1 });

      expect(() => leavePage()).not.toThrow();
      expect(cache.get('/api/feed')).toEqual({ data: 1 });
    });
  });

  describe('sign-out or an identity switch mid-session', () => {
    it('a full sign-out (clearIdentityKeys) mid-session leaves nothing, and the debounce writes nothing back', async () => {
      local.setItem('athlete_id', 'a1');
      seed([['/api/feed', { items: ['a1 run'] }]]);
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      const { clearIdentityKeys } = await import('@/lib/auth/identity-keys');
      clearIdentityKeys();
      cache.set('/api/feed', { data: { items: ['a1 run', 'a1 run 2'] } });
      vi.advanceTimersByTime(2000);
      leavePage();

      expect(written()).toBeNull();
    });

    it.each([
      ['another athlete', { athlete_id: 'a1' }, { athlete_id: 'a2' }],
      ['another coach', { coach_email: 'coach1@example.test' }, { coach_email: 'coach2@example.test' }],
      ['another athlete under the same coach email', { athlete_id: 'a1', coach_email: 'c@example.test' }, { athlete_id: 'a2' }],
    ])('switching to %s saves nothing, and the next page starts clean', async (_name, first, second) => {
      for (const [k, v] of Object.entries(first)) local.setItem(k, v);
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      cache.set('/api/feed', { data: { owner: 'first' } });
      for (const [k, v] of Object.entries(second)) local.setItem(k, v);
      cache.set('/api/groups', { data: [] });
      vi.advanceTimersByTime(2000);
      leavePage();

      expect(written()).toBeNull();
      const next = await openPage();
      expect(next.persistedCacheProvider().get('/api/feed')).toBeUndefined();
    });

    it('a sign-out and a different sign-in after a save never re-saves the first person', async () => {
      local.setItem('athlete_id', 'a1');
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      cache.set('/api/feed', { data: { owner: 'a1' } });
      vi.advanceTimersByTime(2000);
      expect(written()?.id).toBe('a1|');

      local.removeItem('athlete_id');
      leavePage();
      expect(written()).toBeNull();
      local.setItem('athlete_id', 'b2');
      cache.set('/api/groups', { data: [] });
      leavePage();
      expect(written()).toBeNull();
    });

    // ── TWO PRIVACY LEAKS FOUND BY #291, now fixed ───────────────────────────────
    // Pinned as `it.fails` in #1190; swr-persist now tracks the owner per write and
    // retires the page on any identity change other than a key being filled in.

    // `owner` used to be set only by a flush that saw an identity. A page opened signed out
    // (owner '') where A signs in (soft navigation), fills the map, and signs out
    // before any flush ran, then B signs in on the same page: the first flush saw
    // owner '' and saved A's answers under B's name. The next page restored them to B.
    it('A signs in and out before the first flush, then B signs in — B is never served A\'s data', async () => {
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      local.setItem('athlete_id', 'a1');
      cache.set('/api/dashboard/weekly', { data: { owner: 'a1' } });
      local.removeItem('athlete_id'); // sign-out within the 1.5 s debounce
      leavePage(); // flush with nobody signed in: clears, but leaves owner ''
      local.setItem('athlete_id', 'b2');
      cache.set('/api/groups', { data: [] });
      vi.advanceTimersByTime(2000);

      const next = await openPage();
      expect(next.persistedCacheProvider().get('/api/dashboard/weekly')).toBeUndefined();
    });

    // samePerson() accepted a fingerprint that lost one key and then gained a different
    // value for it, one step at a time: 'a1|c' → '|c' (same email) → 'a2|c' (owner
    // '|c', so the id is "only completing"). Athlete a1's answers ended up saved as a2's.
    it('athlete id drifts a1 → (none) → a2 under one coach email — a2 is never served a1\'s data', async () => {
      local.setItem('athlete_id', 'a1');
      local.setItem('coach_email', 'c@example.test');
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      cache.set('/api/dashboard/weekly', { data: { owner: 'a1' } });
      local.removeItem('athlete_id');
      leavePage();
      local.setItem('athlete_id', 'a2');
      leavePage();

      const next = await openPage();
      expect(next.persistedCacheProvider().get('/api/dashboard/weekly')).toBeUndefined();
    });

    it('a sign-out (clearIdentityKeys) also empties the live in-memory cache', async () => {
      local.setItem('athlete_id', 'a1');
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      cache.set('/api/dashboard/weekly', { data: { owner: 'a1' } });
      const { clearIdentityKeys } = await import('@/lib/auth/identity-keys');
      clearIdentityKeys();

      expect(cache.get('/api/dashboard/weekly')).toBeUndefined();
    });

    it('a sign-out before anybody signed in on the page keeps the next sign-in saving', async () => {
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      page.clearPersistedSWRCache(); // clearLocalIdentity() before a new login
      local.setItem('athlete_id', 'a1');
      cache.set('/api/feed', { data: 1 });
      leavePage();

      expect(written()).toEqual({ v: APP_VERSION, id: 'a1|', e: [['/api/feed', 1]] });
    });

    it('never saves an answer fetched while nobody was signed in, unless it is fetched again', async () => {
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      cache.set('/api/public', { data: 'signed out' });
      cache.set('/api/feed', { data: 'signed out' });
      local.setItem('athlete_id', 'a1');
      cache.set('/api/feed', { data: 'a1' });
      leavePage();

      expect(written()?.e).toEqual([['/api/feed', 'a1']]);
    });

    it('losing a key (staff email dropped) retires the page: nothing saved, memory emptied', async () => {
      local.setItem('athlete_id', 'a1');
      local.setItem('coach_email', 'c@example.test');
      const page = await openPage();
      const cache = page.persistedCacheProvider();
      cache.set('/api/feed', { data: 1 });
      local.removeItem('coach_email');
      leavePage();

      expect(written()).toBeNull();
      expect(cache.get('/api/feed')).toBeUndefined();
    });
  });
});
