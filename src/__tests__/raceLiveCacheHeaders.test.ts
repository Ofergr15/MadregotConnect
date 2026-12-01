import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { RESULTS_GRACE_MS } from '@/lib/race-live/viewer';
import {
  LIVE_NO_STORE, LIVE_OUTSIDE_WINDOW, LIVE_OUTSIDE_WINDOW_MAX_AGE_SEC, liveCacheControl, liveWindowOpenForCache,
} from '@/lib/race-live/cache-headers';
import { createBoardGuard, SHARED_TTL_MS, VIEWER_CACHE_MAX_MS, VIEWER_LIMIT } from '@/lib/race-live/load-guard';

/**
 * d0112 (Valencia 2026-12-06): the native app refreshes the live board and the results every 30 s,
 * so inside the race window both say `private, no-store`, and outside it `private, max-age=30`; a
 * degraded board is never a viewer's own copy older than 30 s (was 2 min). The server-side load
 * bounds (5 s spectator snapshot, shared single-flight fallback) are unchanged.
 * Synthetic ids and names only.
 */

const EVENT = uid();
const RUNNER = uid();
const FAN = uid();
const POLL_FROM = '2026-12-06T06:45:00Z';
const POLL_TO = '2026-12-06T13:45:00Z';
const END = Date.parse(POLL_TO);
const DURING = Date.parse('2026-12-06T09:30:00Z');

describe('liveWindowOpenForCache (pure)', () => {
  it('no config / inactive → closed', () => {
    expect(liveWindowOpenForCache(null, DURING)).toBe(false);
    expect(liveWindowOpenForCache(undefined, DURING)).toBe(false);
    expect(liveWindowOpenForCache({ active: false, windowEnd: POLL_TO }, DURING)).toBe(false);
  });
  it('active with no end → open', () => {
    expect(liveWindowOpenForCache({ active: true, windowEnd: null }, DURING)).toBe(true);
  });
  it('active, before the gun → open (fresh first split for the countdown)', () => {
    expect(liveWindowOpenForCache({ active: true, windowEnd: POLL_TO }, Date.parse(POLL_FROM) - 3_600_000)).toBe(true);
  });
  it('open through poll_to + the results grace, inclusive; closed 1 ms after', () => {
    expect(liveWindowOpenForCache({ active: true, windowEnd: POLL_TO }, END)).toBe(true);
    expect(liveWindowOpenForCache({ active: true, windowEnd: POLL_TO }, END + RESULTS_GRACE_MS)).toBe(true);
    expect(liveWindowOpenForCache({ active: true, windowEnd: POLL_TO }, END + RESULTS_GRACE_MS + 1)).toBe(false);
  });
  it('an unparseable end is open (fresh is the safe side)', () => {
    expect(liveWindowOpenForCache({ active: true, windowEnd: 'soon' }, DURING)).toBe(true);
  });
  it('header values: never public; 30 s outside the window', () => {
    expect(liveCacheControl(true)).toBe('private, no-store');
    expect(liveCacheControl(false)).toBe('private, max-age=30');
    expect(LIVE_OUTSIDE_WINDOW_MAX_AGE_SEC).toBe(30);
    expect(`${LIVE_NO_STORE} ${LIVE_OUTSIDE_WINDOW}`).not.toMatch(/public/);
  });
});

describe('load guard: the viewer\'s own cached board is at most 30 s old, and no extra builds', () => {
  type B = { runners: Array<{ position: null }>; who: string };
  const own = vi.fn(async (): Promise<B> => ({ who: 'own', runners: [] }));
  const shared = vi.fn(async (): Promise<B> => ({ who: 'shared', runners: [] }));
  let t: number;
  let g: ReturnType<typeof createBoardGuard<B>>;
  beforeEach(() => {
    t = 5_000_000;
    g = createBoardGuard<B>({ now: () => t });
    own.mockClear(); shared.mockClear();
  });

  it('VIEWER_CACHE_MAX_MS is 30 s (was 2 min)', () => {
    expect(VIEWER_CACHE_MAX_MS).toBe(30_000);
  });

  it('over the viewer limit: own board served up to 30 s, past it a 429 — never a build of their own', async () => {
    for (let i = 0; i < VIEWER_LIMIT; i++) await g.board('v', EVENT, own, shared);
    expect(own).toHaveBeenCalledTimes(VIEWER_LIMIT);
    t += VIEWER_CACHE_MAX_MS;
    expect(await g.board('v', EVENT, own, shared)).toMatchObject({ kind: 'cached', reason: 'viewer-limit', board: { who: 'own' } });
    t += 1;
    expect(await g.board('v', EVENT, own, shared)).toMatchObject({ kind: 'limited' });
    expect(own).toHaveBeenCalledTimes(VIEWER_LIMIT);
    expect(shared).not.toHaveBeenCalled();
  });
});

// ─── routes ──────────────────────────────────────────────────────────────────

const caller = { current: FAN as string };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: caller.current, isStaff: false, isSuperUser: false, role: 'runner', email: 'x' } }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
let db: ReturnType<typeof createMemoryDb>;
let queries = 0;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ ...db.client, from: (t: string) => { queries++; return db.client.from(t); } }),
}));

const { resetSpectatorCache, snapshotStats } = await import('@/lib/race-live/spectator');
const { raceBoardGuard } = await import('@/lib/race-live/load-guard');
const { GET: BOARD } = await import('@/app/api/race-live/[eventId]/route');
const { GET: RESULTS } = await import('@/app/api/race-live/[eventId]/results/route');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };

function seed(cfg: { active: boolean } | null = { active: true }) {
  db = createMemoryDb({
    schema: {
      race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
      events: ['id', 'date'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elapsed_duration', 'garmin_activity_id', 'strava_activity_id', 'activity_type'],
    },
  });
  if (cfg) db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: cfg.active, last_polled_at: null, poll_from: POLL_FROM, poll_to: POLL_TO });
  db.tables.events.push({ id: EVENT, date: '2026-12-06' });
  db.tables.race_entries.push({ event_id: EVENT, athlete_id: RUNNER, bib: '101', live_opt_out: false, goal_sec: 10_800, livetrack_url: null, livetrack_state: null });
  db.tables.athletes.push({ id: RUNNER, name: 'Runner A', avatar_url: null }, { id: FAN, name: 'Fan A', avatar_url: null });
  db.tables.race_splits.push({ event_id: EVENT, athlete_id: RUNNER, point: '5k', elapsed_sec: 1_500, source: 'manual' });
}

const at = (ms: number) => vi.setSystemTime(ms);
const board = async (who: string) => { caller.current = who; return BOARD(new Request('http://x') as never, ctx); };
const results = async (who: string) => { caller.current = who; return RESULTS(new Request('http://x') as never, ctx); };

beforeEach(() => {
  seed();
  resetSpectatorCache();
  raceBoardGuard.reset();
  queries = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  at(DURING);
});

describe('GET /api/race-live/{eventId} — Cache-Control', () => {
  it('inside the window: spectator and runner both private, no-store', async () => {
    expect((await board(FAN)).headers.get('cache-control')).toBe('private, no-store');
    expect((await board(RUNNER)).headers.get('cache-control')).toBe('private, no-store');
  });
  it('in the results grace after poll_to: still no-store; after it: max-age=30', async () => {
    at(END + RESULTS_GRACE_MS - 1_000);
    expect((await board(FAN)).headers.get('cache-control')).toBe('private, no-store');
    resetSpectatorCache();
    at(END + RESULTS_GRACE_MS + 1_000);
    expect((await board(FAN)).headers.get('cache-control')).toBe('private, max-age=30');
    expect((await board(RUNNER)).headers.get('cache-control')).toBe('private, max-age=30');
  });
  it('an inactive board: max-age=30', async () => {
    seed({ active: false });
    expect((await board(FAN)).headers.get('cache-control')).toBe('private, max-age=30');
  });
  it('a degraded (cached) board carries the same header', async () => {
    for (let i = 0; i < VIEWER_LIMIT; i++) await board(FAN);
    const res = await board(FAN);
    const body = await res.json();
    expect(body.degraded).toBe('viewer-limit');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
  it('DB load unchanged: 50 fans polling every 30 s for 5 min inside the window = one snapshot build per poll round at most', async () => {
    const fans = Array.from({ length: 50 }, () => uid());
    for (const f of fans) db.tables.athletes.push({ id: f, name: 'Fan', avatar_url: null });
    for (let s = 0; s < 300; s += 30) {
      at(DURING + s * 1000);
      for (const f of fans) expect((await board(f)).headers.get('cache-control')).toBe('private, no-store');
    }
    // 10 rounds, each inside one 5 s snapshot TTL → exactly one build per round.
    expect(snapshotStats.builds).toBe(10);
    expect(SHARED_TTL_MS).toBeGreaterThanOrEqual(5_000);
  });
});

describe('GET /api/race-live/{eventId}/results — Cache-Control', () => {
  it('inside the window: no-store', async () => {
    const res = await results(FAN);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
  it('after poll_to + grace: max-age=30; inactive: max-age=30', async () => {
    at(END + RESULTS_GRACE_MS + 1);
    expect((await results(FAN)).headers.get('cache-control')).toBe('private, max-age=30');
    seed({ active: false });
    at(DURING);
    expect((await results(FAN)).headers.get('cache-control')).toBe('private, max-age=30');
  });
  it('no config row: max-age=30 (no race window was ever set up)', async () => {
    seed(null);
    expect((await results(FAN)).headers.get('cache-control')).toBe('private, max-age=30');
  });
  it('the config read failing does not fail the results; the answer is no-store', async () => {
    const orig = db.client.from.bind(db.client);
    (db.client as { from: (t: string) => unknown }).from = (t: string) => (t === 'race_live_config' ? orig('no_such_table') : orig(t));
    const res = await results(FAN);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});
