import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R12: Strava token refresh and webhook gaps that made an athlete's runs stop
 * syncing, or told a working account to reconnect.
 *
 *  - every failed refresh read as "refused": a 429 / 500 / timeout on the token
 *    call marked the connection failed ("Reconnect needed").
 *  - two refreshes at once (webhook + poll + app open): the loser's exchange is
 *    refused with a refresh token the winner already rotated and stored, and the
 *    loser marked a healthy connection failed.
 *  - a lost write of the rotated token was never logged.
 *  - a deauthorization webhook (object_type athlete) was ignored.
 */
vi.mock('@/lib/encryption', () => ({
  encrypt: (v: unknown) => `enc:${JSON.stringify(v)}`,
  decrypt: (s: string) => JSON.parse(s.slice(4)),
}));

const { refreshStravaToken, refreshStravaTokenResult } = await import('@/lib/strava/client');
const { getValidStravaToken } = await import('@/lib/strava/enrich');
const { webhookDecision } = await import('@/lib/strava/webhook-dedupe');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const savedEnv = { ...process.env };
const FUTURE = Math.floor(Date.now() / 1000) + 6 * 3600;
const EXPIRED = { access_token: 'old-a', refresh_token: 'old-r', expires_at: 1, athlete_id: 7 };

beforeEach(() => {
  process.env.STRAVA_CLIENT_ID = 'cid';
  process.env.STRAVA_CLIENT_SECRET = 'csecret';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.env = { ...savedEnv };
});

/** athletes row store: `stored` is what a re-read sees; writes are recorded. */
function db(opts: { stored?: unknown; writeError?: { code: string; message: string } } = {}) {
  const writes: unknown[] = [];
  const reads: number[] = [];
  const client = {
    from: () => {
      const b: Record<string, unknown> = {};
      let op = 'select';
      b.select = () => b;
      b.update = (v: unknown) => { op = 'update'; writes.push(v); return b; };
      b.eq = () => b;
      b.maybeSingle = async () => { reads.push(1); return { data: opts.stored === undefined ? null : { strava_auth: opts.stored }, error: null }; };
      b.then = (res: (v: unknown) => unknown) => Promise.resolve(op === 'update' ? { error: opts.writeError ?? null } : { data: null, error: null }).then(res);
      return b;
    },
  };
  return { client: client as never, writes, reads };
}

describe('refreshStravaTokenResult: refused vs try-again', () => {
  it.each([400, 401, 403])('%i = refused (the credential is dead)', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'Bad Request' }, status)));
    expect(await refreshStravaTokenResult('r')).toEqual({ ok: false, refused: true, status });
  });

  it.each([429, 500])('%i = not refused (Strava busy/broken, the credential is fine)', async (status) => {
    const f = vi.fn(async () => json({ message: 'nope' }, status));
    vi.stubGlobal('fetch', f);
    expect(await refreshStravaTokenResult('r')).toEqual({ ok: false, refused: false, status });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a network failure and missing app credentials are not refusals', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await refreshStravaTokenResult('r')).toEqual({ ok: false, refused: false, status: null });
    delete process.env.STRAVA_CLIENT_ID;
    expect(await refreshStravaTokenResult('r')).toEqual({ ok: false, refused: false, status: null });
  });

  it('refreshStravaToken keeps its old contract (tokens or null)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ access_token: 'a', refresh_token: 'r2', expires_at: 5, athlete: { id: 3 } })));
    expect(await refreshStravaToken('r')).toEqual({ access_token: 'a', refresh_token: 'r2', expires_at: 5, athlete_id: 3 });
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 400)));
    expect(await refreshStravaToken('r')).toBeNull();
  });
});

describe('getValidStravaToken: why it failed, and the refresh race', () => {
  it('a 429 on refresh reports refused=false and does not re-read the row', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 429)));
    const d = db();
    const onFailure = vi.fn();
    expect(await getValidStravaToken(d.client, 'a1', EXPIRED, onFailure)).toBeNull();
    expect(onFailure).toHaveBeenCalledWith({ refused: false, status: 429 });
    expect(d.reads).toEqual([]);
  });

  it('refused because another request already rotated it: uses the stored winner, reports nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'Bad Request' }, 400)));
    const winner = { access_token: 'win-a', refresh_token: 'win-r', expires_at: FUTURE, athlete_id: 7 };
    const d = db({ stored: `enc:${JSON.stringify(winner)}` });
    const onFailure = vi.fn();
    expect(await getValidStravaToken(d.client, 'a1', EXPIRED, onFailure)).toBe('win-a');
    expect(onFailure).not.toHaveBeenCalled();
    expect(d.writes).toEqual([]);
  });

  it('refused and the row still holds the same refresh token: refused=true', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'Bad Request' }, 400)));
    const d = db({ stored: `enc:${JSON.stringify(EXPIRED)}` });
    const onFailure = vi.fn();
    expect(await getValidStravaToken(d.client, 'a1', EXPIRED, onFailure)).toBeNull();
    expect(onFailure).toHaveBeenCalledWith({ refused: true, status: 400 });
  });

  it('refused, and the stored replacement is itself expired: still refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 401)));
    const d = db({ stored: `enc:${JSON.stringify({ ...EXPIRED, refresh_token: 'other', access_token: 'x' })}` });
    const onFailure = vi.fn();
    expect(await getValidStravaToken(d.client, 'a1', EXPIRED, onFailure)).toBeNull();
    expect(onFailure).toHaveBeenCalledWith({ refused: true, status: 401 });
  });

  it('a lost write of the rotated token is logged (athlete id + code, never the token)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ access_token: 'new-a', refresh_token: 'new-r', expires_at: FUTURE })));
    const d = db({ writeError: { code: '57014', message: 'timeout' } });
    expect(await getValidStravaToken(d.client, 'a1', EXPIRED)).toBe('new-a');
    expect(d.writes).toHaveLength(1);
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .find((c) => String(c[0]).includes('refreshed token not stored'));
    expect(logged?.[1]).toEqual({ athleteId: 'a1', code: '57014' });
    expect(JSON.stringify(logged)).not.toMatch(/new-a|new-r/);
  });

  it('an unexpired token is returned as-is with no call', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await getValidStravaToken(db().client, 'a1', { ...EXPIRED, expires_at: FUTURE })).toBe('old-a');
    expect(f).not.toHaveBeenCalled();
  });
});

describe('webhook: a deauthorization runs the sync that notices it', () => {
  const f = { firstTime: true, alreadyStored: false, inflight: false };
  it('athlete update (Strava\'s deauth event) → sync; its retry → skip_retry', () => {
    expect(webhookDecision({ object_type: 'athlete', aspect_type: 'update', object_id: 42, owner_id: 42 }, f)).toBe('sync');
    expect(webhookDecision({ object_type: 'athlete', aspect_type: 'update', object_id: 42, owner_id: 42 }, { ...f, firstTime: false })).toBe('skip_retry');
  });
  it('any other athlete event is still ignored', () => {
    expect(webhookDecision({ object_type: 'athlete', aspect_type: 'create', owner_id: 42 }, f)).toBe('ignore');
    expect(webhookDecision({ object_type: 'athlete', aspect_type: 'delete', owner_id: 42 }, f)).toBe('ignore');
    expect(webhookDecision({ object_type: 'athlete', owner_id: 42 }, f)).toBe('ignore');
    expect(webhookDecision({ object_type: 'athlete', aspect_type: 'update' }, f)).toBe('ignore');
  });
});
