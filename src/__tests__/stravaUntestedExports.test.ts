import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * T-63 (A): every module under src/lib/strava/ is already imported for real by at
 * least one test, so module-level coverage is complete. This file covers the
 * EXPORTS no test referenced: refreshStaleStravaAvatars, resolveStravaRedirectUri,
 * refreshStravaToken, ensureGpxBucket, readGpx, clearLinkReturn, SEEN_TTL_MS,
 * DEFAULT_SYNC_COOLDOWN_S and EVENT_RETENTION_DAYS.
 *
 * No network: global fetch is stubbed with fixtures; the token lookup and the
 * decryption that avatar-refresh leans on are mocked (they are not under test here).
 */

const tokenFor = vi.hoisted(() => ({ fn: vi.fn(async (_db: unknown, id: string, _t: unknown): Promise<string | null> => `tok-${id}`) }));
vi.mock('@/lib/strava/enrich', () => ({ getValidStravaToken: (db: unknown, id: string, t: unknown) => tokenFor.fn(db, id, t) }));
vi.mock('@/lib/encryption', () => ({ decrypt: (s: string) => ({ access_token: s, refresh_token: 'r', expires_at: 0, athlete_id: 1 }) }));

const { refreshStaleStravaAvatars } = await import('@/lib/strava/avatar-refresh');
const { resolveStravaRedirectUri, refreshStravaToken } = await import('@/lib/strava/client');
const { ensureGpxBucket, readGpx, gpxRef, GPX_BUCKET } = await import('@/lib/strava/gpx-store');
const { clearLinkReturn, signLinkState } = await import('@/lib/strava/link-state');
const { SEEN_TTL_MS, createSeenSet } = await import('@/lib/strava/webhook-dedupe');
const { DEFAULT_SYNC_COOLDOWN_S, EVENT_RETENTION_DAYS, syncCooldownMs, purgeOldStravaEvents } = await import('@/lib/strava/webhook-verify');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const savedEnv = { ...process.env };
afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...savedEnv };
});

// ---------------------------------------------------------------------------
describe('refreshStaleStravaAvatars', () => {
  const STRAVA_DEAD = 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/1/dead/large.jpg';
  const STRAVA_LIVE = 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/2/live/large.jpg';
  const UPLOADED = 'https://example.supabase.co/storage/v1/object/public/avatars/3.jpg';
  const NEW_PHOTO = 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/1/new/large.jpg';
  const NOW = new Date('2026-12-18T10:00:00Z');

  function seed() {
    const db = createMemoryDb({ schema: { app_settings: ['key', 'value'], athletes: ['id', 'avatar_url', 'strava_auth'] } });
    db.tables.athletes.push(
      { id: 'a1', avatar_url: STRAVA_DEAD, strava_auth: 'enc1' },
      { id: 'a2', avatar_url: STRAVA_LIVE, strava_auth: 'enc2' },
      { id: 'a3', avatar_url: UPLOADED, strava_auth: 'enc3' },
      { id: 'a4', avatar_url: STRAVA_DEAD, strava_auth: null },
    );
    return db;
  }

  function stubFetch(profile: unknown = { profile: NEW_PHOTO }) {
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method || 'GET' });
      if (init?.method === 'HEAD') return new Response(null, { status: String(url) === STRAVA_DEAD ? 403 : 200 });
      return json(profile);
    }));
    return calls;
  }

  beforeEach(() => tokenFor.fn.mockClear());

  it('re-reads the photo only for members whose Strava photo stopped loading', async () => {
    const db = seed();
    const calls = stubFetch();
    const res = await refreshStaleStravaAvatars(db.client, NOW);
    expect(res).toEqual({ checked: 2, dead: 1, updated: 1, failed: 0 });
    expect(db.tables.athletes.find((r) => r.id === 'a1')?.avatar_url).toBe(NEW_PHOTO);
    expect(db.tables.athletes.find((r) => r.id === 'a2')?.avatar_url).toBe(STRAVA_LIVE);
    // The uploaded photo is never probed, and a member without Strava is not even selected.
    expect(calls.filter((c) => c.method === 'HEAD').map((c) => c.url).sort()).toEqual([STRAVA_DEAD, STRAVA_LIVE].sort());
    expect(calls.filter((c) => c.method === 'GET').map((c) => c.url)).toEqual(['https://www.strava.com/api/v3/athlete']);
    expect(db.tables.athletes.find((r) => r.id === 'a4')?.avatar_url).toBe(STRAVA_DEAD);
  });

  it('runs once per Israel day: the second call the same day is a no-op', async () => {
    const db = seed();
    stubFetch();
    expect(await refreshStaleStravaAvatars(db.client, NOW)).not.toBeNull();
    // memory-db stamps id/created_at on insert; only key and value matter here.
    expect(db.tables.app_settings.map(({ key, value }) => ({ key, value }))).toEqual([{ key: 'strava_avatar_checked_on', value: '2026-12-18' }]);
    expect(await refreshStaleStravaAvatars(db.client, new Date('2026-12-18T21:00:00Z'))).toBeNull();
  });

  it('drops a dead URL when Strava now answers with its grey placeholder', async () => {
    const db = seed();
    stubFetch({ profile: 'https://www.strava.com/avatar/athlete/large.png' });
    const res = await refreshStaleStravaAvatars(db.client, NOW);
    expect(res?.updated).toBe(1);
    expect(db.tables.athletes.find((r) => r.id === 'a1')?.avatar_url).toBeNull();
  });

  it('a photo the member uploads while the refresh is asking Strava stays', async () => {
    const db = seed();
    stubFetch();
    tokenFor.fn.mockImplementationOnce(async () => { db.tables.athletes.find((r) => r.id === 'a1')!.avatar_url = UPLOADED; return 'tok'; });
    await refreshStaleStravaAvatars(db.client, NOW);
    expect(db.tables.athletes.find((r) => r.id === 'a1')?.avatar_url).toBe(UPLOADED);
  });

  it('counts a member with no usable token as failed and leaves the row alone', async () => {
    const db = seed();
    stubFetch();
    tokenFor.fn.mockResolvedValueOnce(null);
    const res = await refreshStaleStravaAvatars(db.client, NOW);
    expect(res).toEqual({ checked: 2, dead: 1, updated: 0, failed: 1 });
    expect(db.tables.athletes.find((r) => r.id === 'a1')?.avatar_url).toBe(STRAVA_DEAD);
  });

  it('treats a probe that throws (timeout, network) as alive, not dead', async () => {
    const db = seed();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await refreshStaleStravaAvatars(db.client, NOW)).toEqual({ checked: 2, dead: 0, updated: 0, failed: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('resolveStravaRedirectUri', () => {
  it('stays on localhost whatever the env says', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://prod.example';
    process.env.STRAVA_REDIRECT_URI = 'https://prod.example/api/strava/callback';
    expect(resolveStravaRedirectUri(new Request('http://localhost:3000/api/strava'))).toBe('http://localhost:3000/api/strava/callback');
    expect(resolveStravaRedirectUri(new Request('http://127.0.0.1:4000/x'))).toBe('http://127.0.0.1:4000/api/strava/callback');
  });

  it('uses STRAVA_REDIRECT_URI when set off localhost', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example/';
    process.env.STRAVA_REDIRECT_URI = 'https://cb.example/api/strava/callback';
    expect(resolveStravaRedirectUri(new Request('https://app.example/api/strava'))).toBe('https://cb.example/api/strava/callback');
  });

  it('falls back to the app origin (trailing slash trimmed), then the request origin', () => {
    delete process.env.STRAVA_REDIRECT_URI;
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example/';
    expect(resolveStravaRedirectUri(new Request('https://preview.example/api/strava'))).toBe('https://app.example/api/strava/callback');
    delete process.env.NEXT_PUBLIC_APP_URL;
    expect(resolveStravaRedirectUri(new Request('https://preview.example/api/strava'))).toBe('https://preview.example/api/strava/callback');
  });
});

// ---------------------------------------------------------------------------
describe('refreshStravaToken', () => {
  beforeEach(() => {
    process.env.STRAVA_CLIENT_ID = 'cid';
    process.env.STRAVA_CLIENT_SECRET = 'csecret';
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('returns null without calling Strava when the app credentials are missing', async () => {
    delete process.env.STRAVA_CLIENT_SECRET;
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await refreshStravaToken('r1')).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('posts a refresh_token grant and maps the answer', async () => {
    const f = vi.fn(async () => json({ access_token: 'a2', refresh_token: 'r2', expires_at: 1_900_000_000, athlete: { id: 77 } }));
    vi.stubGlobal('fetch', f);
    expect(await refreshStravaToken('r1')).toEqual({ access_token: 'a2', refresh_token: 'r2', expires_at: 1_900_000_000, athlete_id: 77 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.strava.com/oauth/token');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ client_id: 'cid', client_secret: 'csecret', grant_type: 'refresh_token', refresh_token: 'r1' });
  });

  it('defaults athlete_id to 0 when the answer carries no athlete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ access_token: 'a', refresh_token: 'r', expires_at: 1 })));
    expect((await refreshStravaToken('r1'))?.athlete_id).toBe(0);
  });

  it('returns null on a refused refresh, once, without retrying a 400 or a 429', async () => {
    for (const status of [400, 429]) {
      const f = vi.fn(async () => json({ message: 'Bad Request' }, status));
      vi.stubGlobal('fetch', f);
      expect(await refreshStravaToken('r1')).toBeNull();
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it('returns null rather than throwing when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200 })));
    expect(await refreshStravaToken('r1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('gpx-store: ensureGpxBucket / readGpx', () => {
  function storage(opts: { bucket?: unknown; file?: string | null; error?: unknown } = {}) {
    const calls: Array<[string, ...unknown[]]> = [];
    const client: any = {
      storage: {
        getBucket: async (name: string) => (calls.push(['getBucket', name]), { data: opts.bucket ?? null, error: null }),
        createBucket: async (name: string, o: unknown) => (calls.push(['createBucket', name, o]), { data: {}, error: null }),
        from: (bucket: string) => ({
          download: async (path: string) => {
            calls.push(['download', bucket, path]);
            return opts.error ? { data: null, error: opts.error } : { data: opts.file == null ? null : new Blob([opts.file]), error: null };
          },
        }),
      },
    };
    return { client, calls };
  }

  it('creates the bucket private when it does not exist', async () => {
    const s = storage();
    await ensureGpxBucket(s.client);
    expect(s.calls).toEqual([['getBucket', GPX_BUCKET], ['createBucket', GPX_BUCKET, { public: false, fileSizeLimit: 20_000_000 }]]);
  });

  it('leaves an existing bucket alone', async () => {
    const s = storage({ bucket: { id: GPX_BUCKET } });
    await ensureGpxBucket(s.client);
    expect(s.calls).toEqual([['getBucket', GPX_BUCKET]]);
  });

  it('reads a GPX by reference from the private bucket', async () => {
    const s = storage({ file: '<gpx/>' });
    expect(await readGpx(s.client, gpxRef('ath/123.gpx'))).toBe('<gpx/>');
    expect(s.calls).toEqual([['download', GPX_BUCKET, 'ath/123.gpx']]);
  });

  it('reads an old public link by the same path', async () => {
    const s = storage({ file: '<gpx/>' });
    expect(await readGpx(s.client, 'https://x.supabase.co/storage/v1/object/public/run-chat/ath/9%20a.gpx?t=1')).toBe('<gpx/>');
    expect(s.calls).toEqual([['download', GPX_BUCKET, 'ath/9 a.gpx']]);
  });

  it('is null, without a download, for nothing or a foreign URL', async () => {
    const s = storage({ file: 'x' });
    expect(await readGpx(s.client, null)).toBeNull();
    expect(await readGpx(s.client, 'https://elsewhere.example/file.gpx')).toBeNull();
    expect(s.calls).toEqual([]);
  });

  it('is null when the download fails or returns nothing', async () => {
    expect(await readGpx(storage({ error: { message: 'Object not found' } }).client, gpxRef('a/1.gpx'))).toBeNull();
    expect(await readGpx(storage({ file: null }).client, gpxRef('a/1.gpx'))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('clearLinkReturn', () => {
  const KEY = 'k'.repeat(40);

  function db() {
    const m = createMemoryDb({ schema: { app_settings: ['key', 'value', 'updated_at'] } });
    return m;
  }

  it('deletes only this state’s return hint', async () => {
    process.env.ENCRYPTION_KEY = KEY;
    const state = signLinkState('ath-1', 1_000)!;
    const nonce = state.slice('link.'.length).split('.')[2];
    const m = db();
    m.tables.app_settings.push(
      { key: `stravalinkret:${nonce}`, value: 'athletes', updated_at: 'x' },
      { key: `stravalink:${nonce}`, value: 'ath-1', updated_at: 'x' },
      { key: 'stravalinkret:other', value: 'app', updated_at: 'x' },
    );
    await clearLinkReturn(m.client, state);
    expect(m.tables.app_settings.map((r) => r.key).sort()).toEqual([`stravalink:${nonce}`, 'stravalinkret:other'].sort());
  });

  it('does nothing for a missing or malformed state', async () => {
    const m = db();
    await clearLinkReturn(m.client, null);
    await clearLinkReturn(m.client, undefined);
    await clearLinkReturn(m.client, 'not-a-link-state');
    await clearLinkReturn(m.client, 'link.a.b'); // three parts, not four
    await clearLinkReturn(m.client, 'link.a.b..d'); // four parts, empty nonce
    expect(m.log).toEqual([]);
  });

  it('swallows a store that throws', async () => {
    process.env.ENCRYPTION_KEY = KEY;
    const state = signLinkState('ath-1')!;
    const throwing = { from: () => { throw new Error('down'); } };
    await expect(clearLinkReturn(throwing, state)).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe('webhook constants', () => {
  it('SEEN_TTL_MS is ten minutes and is the seen-set default', () => {
    expect(SEEN_TTL_MS).toBe(600_000);
    const s = createSeenSet();
    expect(s.firstTime('k', 0)).toBe(true);
    expect(s.firstTime('k', SEEN_TTL_MS)).toBe(false); // exactly at the TTL: still remembered
    expect(s.firstTime('k', SEEN_TTL_MS + 1)).toBe(true); // past it: forgotten
  });

  it('DEFAULT_SYNC_COOLDOWN_S is what an unset, blank or invalid setting falls back to', () => {
    expect(DEFAULT_SYNC_COOLDOWN_S).toBe(60);
    expect(syncCooldownMs({})).toBe(DEFAULT_SYNC_COOLDOWN_S * 1000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '  ' })).toBe(DEFAULT_SYNC_COOLDOWN_S * 1000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '-5' })).toBe(DEFAULT_SYNC_COOLDOWN_S * 1000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: 'abc' })).toBe(DEFAULT_SYNC_COOLDOWN_S * 1000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '0' })).toBe(0);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '1.5' })).toBe(1500);
  });

  it('EVENT_RETENTION_DAYS sets the purge cutoff', async () => {
    expect(EVENT_RETENTION_DAYS).toBe(7);
    const seen: Array<[string, string]> = [];
    const store = { from: () => ({ insert: async () => ({ error: null }), delete: () => ({ lt: async (c: string, v: string) => (seen.push([c, v]), { error: null }) }) }) };
    const now = Date.parse('2026-12-18T00:00:00Z');
    await purgeOldStravaEvents(store as any, now);
    expect(seen).toEqual([['received_at', new Date(now - EVENT_RETENTION_DAYS * 86_400_000).toISOString()]]);
  });
});
