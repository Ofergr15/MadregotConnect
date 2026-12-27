import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SECURITY (2026-12-19): data showed between users on the same device. After A
 * signed out and B signed in on the same phone, B saw A's cached answers.
 *
 * What was still open after #291:
 *  - the in-memory SWR cache checked the identity only on a WRITE, so on a live
 *    page an account switch served A's answers to every screen B opened (SWR paints
 *    from `cache.get` before it fetches) until that screen's own fetch wrote;
 *  - a page retired by one switch stopped tracking, so a second switch (B → C)
 *    read B's answers out of memory, and a sign-out there emptied nothing;
 *  - an answer to A's request that landed after the sign-out was kept and shown
 *    to B;
 *  - identical in-flight GETs were shared by URL alone, across identities;
 *  - recent searches, the bug-report draft, the club-update draft and the book
 *    favourites rested on the device with no identity and survived a sign-out.
 *
 * Every case below writes as A, switches to B, and asserts nothing of A is
 * readable — in memory, in storage, and on the next page load.
 */

const STORAGE_KEY = 'mc_swr_cache_v1';

let win: EventTarget & Record<string, unknown>;
let local: Storage;

class FakeStorage {
  #items = new Map<string, string>();
  get length() { return this.#items.size; }
  key(i: number) { return Array.from(this.#items.keys())[i] ?? null; }
  getItem(k: string) { return this.#items.get(k) ?? null; }
  setItem(k: string, v: string) { this.#items.set(k, String(v)); }
  removeItem(k: string) { this.#items.delete(k); }
  /** Object.keys(localStorage) in a browser lists the stored names. */
  names() { return Array.from(this.#items.keys()); }
}

/** A fresh document: new modules and listeners over the same device storage. */
async function openPage() {
  vi.resetModules();
  win = Object.assign(new EventTarget(), {
    localStorage: local,
    sessionStorage: new FakeStorage(),
    fetch: (...a: Parameters<typeof fetch>) => globalThis.fetch(...a),
    location: { pathname: '/feed', search: '', assign: () => leavePage(), reload: () => leavePage() },
  }) as unknown as typeof win;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  return import('@/lib/swr-persist');
}

function leavePage() {
  win.dispatchEvent(new Event('pagehide'));
}

function signInAs(id: string) {
  local.setItem('athlete_id', id);
}

/** Everything of A's that could possibly come back, as one string to search. */
function storedText(): string {
  return (local as unknown as FakeStorage).names().map((k) => `${k}=${local.getItem(k)}`).join('\n');
}

beforeEach(() => {
  vi.useFakeTimers();
  local = new FakeStorage() as unknown as Storage;
  vi.stubGlobal('Storage', FakeStorage);
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', new FakeStorage());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('@/lib/auth/bearer-headers');
  vi.doUnmock('@/lib/auth/silent-reauth');
  vi.doUnmock('@/lib/supabase/client');
});

describe('the SWR cache never hands one identity another one\'s answers', () => {
  it('an account switch on a live page: B reads nothing of A, before any write', async () => {
    signInAs('athlete-a');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    cache.set('/api/auth/me', { data: { name: 'A' } });
    cache.set('/api/dashboard/weekly', { data: { km: 42, owner: 'A' } });
    vi.advanceTimersByTime(2000);

    // B signs in over A on the same page, without a sign-out in between.
    signInAs('athlete-b');
    expect(cache.get('/api/auth/me')).toBeUndefined();
    expect(cache.get('/api/dashboard/weekly')).toBeUndefined();
    const keys = Array.from(cache.keys());
    expect(keys).toEqual([]);
    expect(storedText()).not.toContain('owner');

    // And after a reload.
    const next = await openPage();
    const fresh = next.persistedCacheProvider();
    expect(fresh.get('/api/dashboard/weekly')).toBeUndefined();
    expect(fresh.get('/api/auth/me')).toBeUndefined();
  });

  it('a second switch on a retired page (A → B → C): C reads nothing of B', async () => {
    signInAs('athlete-a');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    cache.set('/api/feed', { data: 'A feed' });
    signInAs('athlete-b');
    cache.set('/api/feed', { data: 'B feed' });
    const bSees = cache.get('/api/feed')?.data;
    expect(bSees).toBe('B feed');

    signInAs('athlete-c');
    expect(cache.get('/api/feed')).toBeUndefined();
  });

  it('a sign-out on a retired page empties its memory too', async () => {
    signInAs('athlete-a');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    signInAs('athlete-b');
    cache.set('/api/feed', { data: 'B feed' });
    const { clearIdentityKeys } = await import('@/lib/auth/identity-keys');
    clearIdentityKeys();

    expect(cache.get('/api/feed')).toBeUndefined();
  });

  it('an answer to A\'s request that lands after the sign-out is never shown to B', async () => {
    signInAs('athlete-a');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    const { clearIdentityKeys } = await import('@/lib/auth/identity-keys');
    clearIdentityKeys();
    // A's /api/dashboard/weekly was in flight and answers now, with nobody signed in.
    cache.set('/api/dashboard/weekly', { data: { owner: 'A' } });
    signInAs('athlete-b');

    expect(cache.get('/api/dashboard/weekly')).toBeUndefined();
    leavePage();
    const next = await openPage();
    expect(next.persistedCacheProvider().get('/api/dashboard/weekly')).toBeUndefined();
  });

  it('full sign-out then sign-in: nothing of A in memory, on the device, or after a reload', async () => {
    signInAs('athlete-a');
    local.setItem('athlete_name', 'Runner A');
    const page = await openPage();
    const cache = page.persistedCacheProvider();
    cache.set('/api/athletes/athlete-a/records', { data: { owner: 'A', pr5k: 1234 } });
    leavePage();
    const { saveFeedPage, readSavedFeedPage } = await import('@/lib/feed/feed-cache');
    saveFeedPage([{ id: 'item-of-A' } as never], null);
    // What A typed or picked on this device.
    local.setItem('search_recent', JSON.stringify(['teammate of A']));
    local.setItem('madregot_review_draft', '{"text":"A wrote this"}');
    local.setItem('mc:club-update-draft', '{"title":"A draft"}');
    local.setItem('mc-book-favourites', '["fav of A"]');
    expect(storedText()).toContain('athlete-a');

    const { clearIdentityKeys } = await import('@/lib/auth/identity-keys');
    clearIdentityKeys();
    signInAs('athlete-b');

    expect(cache.get('/api/athletes/athlete-a/records')).toBeUndefined();
    expect(readSavedFeedPage()).toBeNull();
    const left = storedText();
    for (const trace of ['athlete-a', 'Runner A', 'item-of-A', 'teammate of A', 'A wrote this', 'A draft', 'fav of A', 'pr5k']) {
      expect(left).not.toContain(trace);
    }

    const next = await openPage();
    const fresh = next.persistedCacheProvider();
    expect(fresh.get('/api/athletes/athlete-a/records')).toBeUndefined();
    expect(Array.from(fresh.keys())).toEqual([]);
  });

  it('still restores the same person\'s own answers after a reload', async () => {
    signInAs('athlete-a');
    const page = await openPage();
    page.persistedCacheProvider().set('/api/feed', { data: 'A feed' });
    leavePage();

    const next = await openPage();
    expect(next.persistedCacheProvider().get('/api/feed')?.data).toBe('A feed');
  });
});

describe('in-flight GETs are shared only within one identity', () => {
  it('B\'s request never joins the one A started before the switch', async () => {
    vi.useRealTimers();
    vi.doMock('@/lib/auth/bearer-headers', () => ({
      bearerHeaders: async () => ({ Authorization: `Bearer token-${local.getItem('athlete_id')}` }),
      invalidateBearerToken: () => {},
    }));
    vi.doMock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
    vi.doMock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { signOut: async () => {} } }) }));
    await openPage();
    const resolvers: Array<(body: unknown) => void> = [];
    const sentWith: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init: { headers: Record<string, string> }) => {
      sentWith.push(init.headers.Authorization);
      return new Promise((resolve) => {
        resolvers.push((body) => resolve({ ok: true, status: 200, json: async () => body }));
      });
    });
    const { prefetchApi } = await import('@/lib/api');

    signInAs('athlete-a');
    const forA = prefetchApi('/api/auth/me');
    await vi.waitFor(() => expect(sentWith).toHaveLength(1));
    signInAs('athlete-b');
    const forB = prefetchApi('/api/auth/me');
    await vi.waitFor(() => expect(sentWith).toHaveLength(2));

    resolvers[0]({ name: 'A' });
    resolvers[1]({ name: 'B' });
    const bGot = await forB;
    expect(bGot).toEqual({ name: 'B' });
    expect(sentWith[1]).toBe('Bearer token-athlete-b');
    await forA;
  });
});
