import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Q-188 PR 2: a Garmin token the library refreshed during a client's use is written back to
 * athletes.garmin_auth, encrypted like connect writes it (lib/garmin/persist-tokens.ts).
 * Fixtures only: garmin-connect is a fake that refreshes an expired oauth2 the way the real
 * HttpClient does (swaps in a new object with a later expires_at). No Garmin call is made.
 */

const NOW = 1_800_000_000; // epoch seconds
const KEY = 'ab'.repeat(32);

const OAUTH1 = { oauth_token: 'SECRET-o1-token', oauth_token_secret: 'SECRET-o1-secret' };
const EXPIRED = { access_token: 'SECRET-old-access', refresh_token: 'SECRET-old-refresh', expires_at: NOW - 60 };
const VALID = { access_token: 'SECRET-valid-access', refresh_token: 'SECRET-valid-refresh', expires_at: NOW + 3000 };
let refreshCount = 0;
let nextAccess = 'SECRET-new-access';

vi.mock('garmin-connect', () => ({
  GarminConnect: class {
    client: { oauth1Token?: unknown; oauth2Token?: { expires_at: number } } = {};
    loadToken(o1: unknown, o2: { expires_at: number }) { this.client.oauth1Token = o1; this.client.oauth2Token = o2; }
    exportToken() {
      if (!this.client.oauth1Token || !this.client.oauth2Token) throw new Error('exportToken: Token not found');
      return { oauth1: this.client.oauth1Token, oauth2: this.client.oauth2Token };
    }
    private refreshIfExpired() {
      if (this.client.oauth2Token && this.client.oauth2Token.expires_at < NOW) {
        refreshCount++;
        this.client.oauth2Token = { access_token: nextAccess, refresh_token: 'SECRET-new-refresh', expires_at: NOW + 3600 } as never;
      }
    }
    async getActivities() { this.refreshIfExpired(); return []; }
    async getSleepData() { this.refreshIfExpired(); return { dailySleepDTO: { sleepTimeSeconds: 27000 }, restingHeartRate: 48 }; }
    /** Stands in for a re-exchange that also rotates oauth1. */
    async getUserSettings() { this.client.oauth1Token = { oauth_token: 'SECRET-o1-rotated', oauth_token_secret: 'x' }; return {}; }
  },
}));

import { encrypt, decrypt } from '@/lib/encryption';
import { GarminClient } from '@/lib/garmin/client';
import { persistRefreshedGarminTokens, persistRefreshedGarminTokensForAll } from '@/lib/garmin/persist-tokens';
import { fetchNight } from '@/lib/wellness/sweep';

type Auth = { email: string; tokens: Record<string, unknown>; lastAuth: string };
const auth = (oauth2: unknown, oauth1: unknown = OAUTH1): Auth => ({
  email: 'runner@example.com', tokens: { oauth1, oauth2 }, lastAuth: '2026-12-01T00:00:00.000Z',
});

/** athletes table with one row, plus whatever the wellness path writes. */
function fakeDb(initial: string | null, opts: { readError?: boolean; writeError?: boolean; swapBeforeWrite?: string } = {}) {
  const state = { garmin_auth: initial as string | null, reads: 0, writes: 0, from: 0, wellness: 0 };
  const db = {
    from(table: string) {
      state.from++;
      const filters: Record<string, unknown> = {};
      let patch: Record<string, unknown> | null = null;
      const chain = {
        select: () => chain,
        eq: (c: string, v: unknown) => { filters[c] = v; return chain; },
        update: (p: Record<string, unknown>) => { patch = p; return chain; },
        upsert: async () => { state.wellness++; return { error: null }; },
        maybeSingle: async () => {
          state.reads++;
          if (opts.readError) return { data: null, error: { code: 'XX000', message: `boom ${state.garmin_auth}` } };
          if (table === 'athletes' && filters.id === 'ath-1') return { data: { garmin_auth: state.garmin_auth }, error: null };
          return { data: null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const run = async () => {
            if (!patch) return { data: null, error: null };
            state.writes++;
            if (opts.writeError) return { data: null, error: { code: '42501', message: `denied ${String(patch.garmin_auth)}` } };
            if (opts.swapBeforeWrite) state.garmin_auth = opts.swapBeforeWrite;
            if ('garmin_auth' in filters) {
              // The column is JSONB: Postgres casts the filter's text to json before it compares.
              let wanted: unknown;
              try { wanted = JSON.parse(String(filters.garmin_auth)); } catch {
                return { data: null, error: { code: '22P02', message: 'invalid input syntax for type json' } };
              }
              if (wanted !== state.garmin_auth) return { data: [], error: null };
            }
            state.garmin_auth = patch.garmin_auth as string;
            return { data: [{ id: filters.id }], error: null };
          };
          return run().then(res, rej);
        },
      };
      return chain;
    },
  };
  return { db: db as never, state };
}

let saved: string | undefined;
let warn: MockInstance<typeof console.warn>;
let log: MockInstance<typeof console.log>;
beforeEach(() => {
  saved = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = KEY;
  refreshCount = 0;
  nextAccess = 'SECRET-new-access';
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  process.env.ENCRYPTION_KEY = saved;
  vi.restoreAllMocks();
});

const logged = () => JSON.stringify([...warn.mock.calls, ...log.mock.calls]);

describe('persistRefreshedGarminTokens', () => {
  it('unchanged token → no DB call at all', async () => {
    const blob = encrypt(auth(VALID));
    const { db, state } = fakeDb(blob);
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('unchanged');
    expect(state.from).toBe(0);
    expect(state.garmin_auth).toBe(blob);
  });

  it('a client never used (nothing loaded) → no DB call', async () => {
    const blob = encrypt(auth(EXPIRED));
    const { db, state } = fakeDb(blob);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', new GarminClient(blob))).toBe('unchanged');
    expect(state.from).toBe(0);
  });

  it('refreshed oauth2 → one encrypted write with the new token, email and lastAuth kept', async () => {
    const blob = encrypt(auth(EXPIRED));
    const { db, state } = fakeDb(blob);
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    expect(refreshCount).toBe(1);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('written');
    expect(state.writes).toBe(1);
    expect(state.garmin_auth).not.toContain('SECRET');
    const stored = decrypt(state.garmin_auth!) as Auth;
    expect(stored.email).toBe('runner@example.com');
    expect(stored.lastAuth).toBe('2026-12-01T00:00:00.000Z');
    expect(stored.tokens.oauth1).toEqual(OAUTH1);
    expect(stored.tokens.oauth2).toMatchObject({ access_token: 'SECRET-new-access', expires_at: NOW + 3600 });
    // Logged: that it happened, never what.
    expect(logged()).not.toContain('SECRET');
  });

  it('after a write the same client loads the fresh token: no second refresh, no second write', async () => {
    const blob = encrypt(auth(EXPIRED));
    const { db, state } = fakeDb(blob);
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    await persistRefreshedGarminTokens(db, 'ath-1', client);
    await client.getActivities(0, 10);
    expect(refreshCount).toBe(1);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('unchanged');
    expect(state.writes).toBe(1);
  });

  it('a changed oauth1 is written too', async () => {
    const blob = encrypt(auth(VALID));
    const { db, state } = fakeDb(blob);
    const client = new GarminClient(blob);
    await client.getActivities(0, 1);
    await client.getUserSettings();
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('written');
    expect(state.writes).toBe(1);
    const stored = decrypt(state.garmin_auth!) as Auth;
    expect(stored.tokens.oauth1).toMatchObject({ oauth_token: 'SECRET-o1-rotated' });
    expect(stored.tokens.oauth2).toEqual(VALID);
  });

  it('an older token is never written over a newer one (another instance refreshed first)', async () => {
    const blob = encrypt(auth(EXPIRED));
    const client = new GarminClient(blob);
    await client.getActivities(0, 10); // ours: expires NOW+3600
    const newer = encrypt(auth({ access_token: 'SECRET-other-instance', expires_at: NOW + 7200 }));
    const { db, state } = fakeDb(newer);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('stale');
    expect(state.writes).toBe(0);
    expect(state.garmin_auth).toBe(newer);
  });

  it('ours newer than the other instance’s → written over it', async () => {
    const blob = encrypt(auth(EXPIRED));
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    const older = encrypt(auth({ access_token: 'SECRET-other-instance', expires_at: NOW + 100 }));
    const { db, state } = fakeDb(older);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('written');
    expect((decrypt(state.garmin_auth!) as Auth).tokens.oauth2).toMatchObject({ access_token: 'SECRET-new-access' });
  });

  it('the athlete reconnected meanwhile (new oauth1 on the row) → left alone', async () => {
    const blob = encrypt(auth(EXPIRED));
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    const reconnected = encrypt(auth({ access_token: 'SECRET-reconnect', expires_at: NOW + 10 }, { oauth_token: 'SECRET-o1-new' }));
    const { db, state } = fakeDb(reconnected);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('stale');
    expect(state.writes).toBe(0);
  });

  it('the row changed between read and write (compare-and-swap misses) → not overwritten', async () => {
    const blob = encrypt(auth(EXPIRED));
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    const sneaked = encrypt(auth(VALID));
    const { db, state } = fakeDb(blob, { swapBeforeWrite: sneaked });
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('stale');
    expect(state.garmin_auth).toBe(sneaked);
  });

  it('a disconnected row (no credential) is never written back', async () => {
    const blob = encrypt(auth(EXPIRED));
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    const { db, state } = fakeDb(null);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', client)).toBe('gone');
    expect(state.writes).toBe(0);
  });

  it('read/write errors and a bad key → logged without secrets, never thrown', async () => {
    const blob = encrypt(auth(EXPIRED));
    for (const opts of [{ readError: true }, { writeError: true }]) {
      const client = new GarminClient(blob);
      await client.getActivities(0, 10);
      const { db } = fakeDb(blob, opts);
      await expect(persistRefreshedGarminTokens(db, 'ath-1', client)).resolves.toBe('error');
    }
    const client = new GarminClient(blob);
    await client.getActivities(0, 10);
    const { db } = fakeDb('not-a-ciphertext');
    await expect(persistRefreshedGarminTokens(db, 'ath-1', client)).resolves.toBe('error');
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.map((c) => (c[1] as { stage: string }).stage)).toEqual(['read', 'write', 'decrypt']);
    const out = logged();
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain(blob);
    expect(out).not.toContain('boom');
    expect(out).not.toContain('denied');
  });

  it('anything that is not a GarminClient (test fakes, injected clients) is skipped', async () => {
    const { db, state } = fakeDb(null);
    expect(await persistRefreshedGarminTokens(db, 'ath-1', { deleteWorkout: async () => {} })).toBe('skipped');
    expect(await persistRefreshedGarminTokens(db, null, new GarminClient(encrypt(auth(VALID))))).toBe('skipped');
    expect(state.from).toBe(0);
  });

  it('ForAll persists each athlete of a client map', async () => {
    const blob = encrypt(auth(EXPIRED));
    const { db, state } = fakeDb(blob);
    const used = new GarminClient(blob);
    await used.getActivities(0, 1);
    await persistRefreshedGarminTokensForAll(db, new Map<string, unknown>([['ath-1', used], ['ath-2', new GarminClient(blob)]]));
    expect(state.writes).toBe(1);
  });
});

describe('a call site: a persist failure never fails the work', () => {
  it('fetchNight still returns and stores the night when the token write-back errors', async () => {
    const blob = encrypt(auth(EXPIRED));
    const { db, state } = fakeDb(blob, { writeError: true });
    const night = await fetchNight(db, 'ath-1', '2026-12-17');
    expect(night).toEqual({ sleep_seconds: 27000, resting_hr: 48 });
    expect(state.wellness).toBe(1);
    expect(state.writes).toBe(1);
    expect(warn).toHaveBeenCalledWith('[garmin-tokens] refreshed token not stored', expect.objectContaining({ athleteId: 'ath-1', stage: 'write' }));
    expect(logged()).not.toContain('SECRET');
  });

  it('fetchNight writes the refreshed token back', async () => {
    const blob = encrypt(auth(EXPIRED));
    const { db, state } = fakeDb(blob);
    await fetchNight(db, 'ath-1', '2026-12-17');
    expect((decrypt(state.garmin_auth!) as Auth).tokens.oauth2).toMatchObject({ access_token: 'SECRET-new-access' });
  });
});

describe('guard: every GarminClient use writes a refreshed token back', () => {
  const ROOT = process.cwd();
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
  const constructing = files(join(ROOT, 'src'))
    .map((f) => ({ path: relative(ROOT, f).split('\\').join('/'), src: readFileSync(f, 'utf8') }))
    .filter((f) => /new GarminClient\(/.test(f.src));

  /** Each file that builds a client, and how many helper calls it makes (see PR body for the sites). */
  const EXPECTED: Record<string, number> = {
    'src/app/api/garmin/sync-activities/route.ts': 2, // cron + member sync (finally); PATCH backfills (map)
    'src/app/api/garmin/activity-details/route.ts': 1,
    'src/app/api/academy/segments/route.ts': 1,
    'src/lib/garmin/push-week.ts': 2, // finally: push-workouts, watch/resend, dispatch/resend; and the client of afterCancel
    'src/lib/garmin/history-backfill.ts': 3, // each return after the client exists
    'src/lib/garmin/stream-backfill.ts': 1, // map
    'src/lib/garmin/workout-id-backfill.ts': 1,
    'src/lib/wellness/sweep.ts': 2, // nightly sweep + fetchNight
    'src/lib/wellness/west-nights.ts': 1, // finally: the second look for last night
    'src/lib/day-session/watch.ts': 2,
    'src/lib/day-session/try-own.ts': 3, // failed, sent, taken off the watch
    'src/lib/plans/club-week-cleanup.ts': 1,
    'src/lib/plans/easy-week-server.ts': 1, // finally: the pack's workouts, or the easy runs, off the watch (easyWeekSends.test.ts runs it)
    'src/lib/plan-execution/resolve.ts': 1,
  };
  const calls = (src: string) => (src.match(/\bpersistRefreshedGarminTokens(ForAll)?\(\s*\w/g) ?? []).length;

  it('the list of files that build a GarminClient is exactly the known one', () => {
    expect(constructing.map((f) => f.path).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s calls the helper %i time(s)', (path, n) => {
    const f = constructing.find((x) => x.path === path)!;
    expect(f.src).toMatch(/from '@\/lib\/garmin\/persist-tokens'/);
    expect(calls(f.src)).toBe(n);
  });
});
