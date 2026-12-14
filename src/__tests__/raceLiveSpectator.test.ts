import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { POINTS } from '@/lib/race-live/core';

/**
 * Task 218: spectators read one shared 5 s snapshot of the board instead of ~9 queries each.
 * Same output as liveBoard() for a spectator, the same privacy, a runner still gets their own
 * board; and the measured cost on a seeded race (docs/race-live-perf.md).
 */
const EVENT = uid();
const RUNNERS = Array.from({ length: 25 }, () => uid());
const FANS = Array.from({ length: 50 }, () => uid());
const HIDDEN = RUNNERS[3];
const caller = { current: FANS[0] as string };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: caller.current, isStaff: false, isSuperUser: false, role: 'runner', email: 'x' } }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
let db: ReturnType<typeof createMemoryDb>;
let queries = 0;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ ...db.client, from: (t: string) => { queries++; return db.client.from(t); } }),
}));

const { liveBoard } = await import('@/lib/race-live/server');
const { spectatorBoard, resetSpectatorCache, snapshotStats, SNAPSHOT_TTL_MS } = await import('@/lib/race-live/spectator');
const { GET: BOARD } = await import('@/app/api/race-live/[eventId]/route');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const NOW = Date.parse('2026-12-06T09:30:00Z');

function seed() {
  db = createMemoryDb({
    schema: {
      race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
    },
    unique: { race_positions: [['event_id', 'athlete_id']] },
  });
  db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, last_polled_at: null, poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:45:00Z' });
  RUNNERS.forEach((id, i) => {
    db.tables.race_entries.push({ event_id: EVENT, athlete_id: id, bib: String(100 + i), live_opt_out: id === HIDDEN, goal_sec: 12_000, livetrack_url: null, livetrack_state: null });
    db.tables.athletes.push({ id, name: `Runner ${i}`, avatar_url: null });
    // Every runner past half way: 7 splits each.
    for (const p of POINTS.slice(0, 7)) db.tables.race_splits.push({ event_id: EVENT, athlete_id: id, point: p.key, elapsed_sec: Math.round(p.m * (0.28 + i / 1000)), source: 'manual' });
    db.tables.race_positions.push({ event_id: EVENT, athlete_id: id, lat: 39.47, lon: -0.37, distance_m: 22_000 + i * 50, elapsed_sec: 6_500, at: new Date(NOW - 30_000).toISOString() });
  });
  FANS.forEach((id, i) => {
    db.tables.athletes.push({ id, name: `Fan ${i}`, avatar_url: null });
    if (i % 2 === 0) db.tables.race_map_viewers.push({ event_id: EVENT, athlete_id: id });
  });
}

beforeEach(() => {
  seed();
  resetSpectatorCache();
  queries = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

const strip = (b: Awaited<ReturnType<typeof liveBoard>>) => JSON.parse(JSON.stringify(b));

describe('spectatorBoard', () => {
  it('a map fan and a non-map fan get exactly what liveBoard gives them', async () => {
    for (const fan of [FANS[0], FANS[1]]) {
      resetSpectatorCache();
      expect(strip((await spectatorBoard(db.client as never, EVENT, fan, NOW))!)).toEqual(strip(await liveBoard(db.client as never, EVENT, fan, NOW)));
    }
  });
  it('privacy: no opted-out runner; positions only for a map fan, only inside the window', async () => {
    const map = (await spectatorBoard(db.client as never, EVENT, FANS[0], NOW))!;
    expect(map.runners.some((r) => r.athleteId === HIDDEN)).toBe(false);
    expect(map.runners.every((r) => r.position !== null)).toBe(true);
    const noMap = (await spectatorBoard(db.client as never, EVENT, FANS[1], NOW))!;
    expect(noMap.runners.every((r) => r.position === null)).toBe(true);
    const after = Date.parse('2026-12-06T14:00:00Z');
    const late = (await spectatorBoard(db.client as never, EVENT, FANS[0], after))!;
    expect(late.runners.every((r) => r.position === null)).toBe(true);
  });
  it('a runner on the board (opted out or not) takes the full path', async () => {
    expect(await spectatorBoard(db.client as never, EVENT, RUNNERS[0], NOW)).toBeNull();
    expect(await spectatorBoard(db.client as never, EVENT, HIDDEN, NOW)).toBeNull();
  });
  it('one build per TTL, shared by every fan; a burst waits on the same build', async () => {
    await Promise.all(FANS.map((f) => spectatorBoard(db.client as never, EVENT, f, NOW)));
    expect(snapshotStats.builds).toBe(1);
    await spectatorBoard(db.client as never, EVENT, FANS[2], NOW + SNAPSHOT_TTL_MS - 1);
    expect(snapshotStats.builds).toBe(1);
    await spectatorBoard(db.client as never, EVENT, FANS[2], NOW + SNAPSHOT_TTL_MS);
    expect(snapshotStats.builds).toBe(2);
  });
});

describe('GET /api/race-live/{eventId}', () => {
  const get = async (who: string) => { caller.current = who; return BOARD(new Request('http://x') as never, ctx); };
  it('inside the race window both a spectator and a runner get private, no-store (d0112); a runner gets their own board with isSelf', async () => {
    const fan = await get(FANS[0]);
    expect(fan.headers.get('cache-control')).toBe('private, no-store');
    const me = await get(HIDDEN);
    expect(me.headers.get('cache-control')).toBe('private, no-store');
    const body = await me.json();
    expect(body.runners.find((r: { athleteId: string }) => r.athleteId === HIDDEN)).toMatchObject({ isSelf: true });
  });

  it('measured: 50 fans polling every 30 s for 10 min — queries per poll and latency (docs/race-live-perf.md)', async () => {
    const run = async (fast: boolean) => {
      vi.stubEnv('RACE_LIVE_SPECTATOR_CACHE', fast ? '1' : '0');
      resetSpectatorCache();
      queries = 0;
      const lat: number[] = [];
      let polls = 0;
      for (let s = 0; s < 600; s += 30) {
        for (let i = 0; i < FANS.length; i++) {
          // The fans' polls spread across the 30 s.
          vi.setSystemTime(NOW + s * 1000 + Math.round((i / FANS.length) * 30_000));
          const t0 = performance.now();
          const res = await get(FANS[i]);
          await res.json();
          lat.push(performance.now() - t0);
          polls++;
        }
      }
      vi.unstubAllEnvs();
      lat.sort((a, b) => a - b);
      return { polls, queriesPerPoll: queries / polls, p50: lat[Math.floor(lat.length * 0.5)], p95: lat[Math.ceil(lat.length * 0.95) - 1] };
    };
    const full = await run(false);
    const fast = await run(true);
    console.log(`[task 218] full: ${full.queriesPerPoll.toFixed(2)} queries/poll, p50 ${full.p50.toFixed(2)} ms, p95 ${full.p95.toFixed(2)} ms | snapshot: ${fast.queriesPerPoll.toFixed(2)} queries/poll, p50 ${fast.p50.toFixed(2)} ms, p95 ${fast.p95.toFixed(2)} ms (${fast.polls} polls)`);
    expect(full.queriesPerPoll).toBeGreaterThanOrEqual(8);
    // A build every 5 s (120 in 10 min) of a fixed handful of queries, spread over 1000 polls.
    expect(fast.queriesPerPoll).toBeLessThan(2);
    expect(fast.queriesPerPoll).toBeLessThan(full.queriesPerPoll / 5);
  }, 120_000);
});
