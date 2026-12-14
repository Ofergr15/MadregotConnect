import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { POINTS, type PointKey } from '@/lib/race-live/core';

/**
 * Round 8, task 217 — END-TO-END RACE REPLAY. A seeded marathon (Valencia shape: gun 08:15 local,
 * window 07:45–14:45) and 25 runners replayed through the REAL routes on a fake clock:
 *   - each runner's phone   → POST /api/race-live/{id}/position every 60 s (one restarts mid-race and resumes)
 *   - staff off the official app → POST /api/race-live/{id}/manual at 10k, half, 30k, finish
 *   - a fan                 → GET  /api/race-live/{id} at 5 checkpoints
 * and the viewer output is asserted at each checkpoint and at the end (every finish time, the order).
 *
 * The scenario mirrors the dry-run fixture's shape (#250: same seed, gun, corral spread, 4:00–6:30
 * paces, GPS 1 % long); it is inline so this test runs on main without #250.
 */

const EVENT = uid();
const RUNNERS = Array.from({ length: 25 }, () => uid());
const FAN = uid();
const STAFF = uid();
const caller = { current: FAN as string };

vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const real = await orig<typeof import('@/lib/auth/self-or-staff')>();
  const who = () => ({ athleteId: caller.current, isStaff: caller.current === STAFF, isSuperUser: false, role: caller.current === STAFF ? 'coach' : 'runner', email: 'x' });
  return {
    ...real,
    resolveVerifiedCaller: async () => ({ denied: null, caller: who() }),
    requireStaffCaller: async () => (caller.current === STAFF
      ? { denied: null, caller: who() }
      : { denied: new Response(JSON.stringify({ error: 'Staff access required' }), { status: 403 }), caller: who() }),
  };
});
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
const pushes: string[] = [];
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async () => [],
  sendPushLocalized: async () => { pushes.push('x'); return { sent: 0, byAthlete: {} }; },
  persistNotifications: async () => {},
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { POST: POSITION } = await import('@/app/api/race-live/[eventId]/position/route');
const { POST: MANUAL } = await import('@/app/api/race-live/[eventId]/manual/route');
const { GET: BOARD } = await import('@/app/api/race-live/[eventId]/route');

const GUN = Date.parse('2026-12-06T07:15:00Z');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const RACE_M = 42_195;
const GPS = 1.01;
const CADENCE_SEC = 60;

// ── the scenario (deterministic) ──────────────────────────────────────────────
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
interface Runner { id: string; name: string; startMs: number; paceSecPerKm: number; restartAt: number | null }
const rand = rng(6122026);
const runners: Runner[] = RUNNERS.map((id, i) => ({
  id, name: `Runner ${String(i).padStart(2, '0')}`,
  startMs: GUN + Math.round(rand() * 600) * 1000,
  paceSecPerKm: 240 + Math.round(rand() * 150),
  restartAt: null,
}));
runners[7].restartAt = GUN + 90 * 60_000; // one phone reboots at 1:30 and comes back 3 min later
const RESTART_OFF_MS = 180_000;
/** Chip time at a course distance (whole seconds, as typed off the official app). */
const chipSec = (r: Runner, m: number) => Math.round((m / 1000) * r.paceSecPerKm);
const finishMs = (r: Runner) => r.startMs + chipSec(r, RACE_M) * 1000;
const trueGpsM = (r: Runner, ms: number) => Math.min(RACE_M * GPS, Math.max(0, ((ms - r.startMs) / 1000 / r.paceSecPerKm) * 1000 * GPS));
const clock = (sec: number) => `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const TYPED: PointKey[] = ['10k', 'half', '30k', 'finish'];
const POINT_M = Object.fromEntries(POINTS.map((p) => [p.key, p.m])) as Record<PointKey, number>;

function seed() {
  db = createMemoryDb({
    schema: {
      events: ['id', 'date', 'name'],
      race_live_config: ['event_id', 'source', 'active', 'push_enabled', 'last_polled_at', 'poll_from', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_milestones: ['event_id', 'athlete_id', 'milestone', 'sent'],
      race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id', 'role', 'is_academy'],
      athlete_follows: ['follower_id', 'followee_id'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'payload', 'occurred_at'],
    },
    unique: {
      race_positions: [['event_id', 'athlete_id']],
      race_map_viewers: [['event_id', 'athlete_id']],
      race_splits: [['event_id', 'athlete_id', 'point']],
      race_milestones: [['event_id', 'athlete_id', 'milestone']],
    },
  });
  db.tables.events.push({ id: EVENT, date: '2026-12-06', name: 'Valencia' });
  db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, push_enabled: false, last_polled_at: null, poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:45:00Z' });
  runners.forEach((r, i) => {
    db.tables.race_entries.push({ event_id: EVENT, athlete_id: r.id, bib: String(1000 + i), live_opt_out: false, goal_sec: Math.round(42.195 * r.paceSecPerKm) });
    db.tables.athletes.push({ id: r.id, name: r.name, avatar_url: null, group_id: null, role: 'runner', is_academy: false });
  });
  db.tables.athletes.push({ id: FAN, name: 'Fan', avatar_url: null }, { id: STAFF, name: 'Coach', avatar_url: null });
  db.tables.race_map_viewers.push({ event_id: EVENT, athlete_id: FAN });
}

type Ev = { t: number; kind: 'pos' | 'chip'; r: Runner; point?: PointKey };
function timeline(): Ev[] {
  const evs: Ev[] = [];
  for (const r of runners) {
    const end = finishMs(r);
    let last = 0;
    for (let t = r.startMs; t < end; t += CADENCE_SEC * 1000) {
      if (r.restartAt && t > r.restartAt && t < r.restartAt + RESTART_OFF_MS) continue;
      evs.push({ t, kind: 'pos', r });
      last = t;
    }
    // The point on the line, unless the last one was only seconds before (the server's 8 s floor).
    if (end - last >= 10_000) evs.push({ t: end, kind: 'pos', r });
    // Staff type the chip time ~2 min after the runner crosses the mat.
    for (const point of TYPED) evs.push({ t: r.startMs + chipSec(r, POINT_M[point]) * 1000 + 120_000, kind: 'chip', r, point });
  }
  return evs.sort((a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'pos' ? -1 : 1));
}

/** The phone's own session: counters restart at the reboot, and the first post after says resume. */
const session = new Map<string, { originMs: number; baseM: number; baseSec: number; resumeNext: boolean }>();
function phoneBody(r: Runner, t: number) {
  let s = session.get(r.id);
  if (!s) { s = { originMs: r.startMs, baseM: 0, baseSec: 0, resumeNext: false }; session.set(r.id, s); }
  if (r.restartAt && t >= r.restartAt + RESTART_OFF_MS && s.originMs === r.startMs) {
    s.originMs = r.restartAt + RESTART_OFF_MS; s.resumeNext = true;
  }
  const ownM = trueGpsM(r, t) - (s.originMs === r.startMs ? 0 : trueGpsM(r, s.originMs));
  const ownSec = Math.round((t - s.originMs) / 1000);
  const body: Record<string, unknown> = {
    lat: 39.47, lon: -0.37, at: new Date(t).toISOString(),
    distanceM: Math.round(s.baseM + ownM), elapsedSec: s.baseSec + ownSec,
  };
  if (s.resumeNext) body.resume = true;
  return { body, s };
}

async function post(handler: typeof POSITION, who: string, body: unknown) {
  caller.current = who;
  const res = await handler(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never, ctx);
  return { status: res.status, body: await res.json() };
}
async function board() {
  caller.current = FAN;
  const res = await BOARD(new Request('http://x') as never, ctx);
  expect(res.status).toBe(200);
  return res.json() as Promise<{ enabled: boolean; runners: Array<{ athleteId: string; name: string; state: string; splits: Array<{ point: string; elapsedSec: number }>; lastSec: number | null; predictedSec: number | null; position: { distanceM: number } | null }> }>;
}

const CHECKPOINTS = [45, 90, 150, 210, 300].map((min) => GUN + min * 60_000);

beforeEach(() => {
  seed();
  session.clear();
  pushes.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(GUN - 30 * 60_000);
});
afterEach(() => vi.useRealTimers());

describe('race replay end to end (25 runners, real routes)', () => {
  it('the viewer is right at 5 checkpoints and the final results are the chip times', async () => {
    const evs = timeline();
    const statuses: Record<string, number> = {};
    const seen: Array<{ at: number; b: Awaited<ReturnType<typeof board>> }> = [];
    let next = 0;
    for (const ev of evs) {
      while (next < CHECKPOINTS.length && CHECKPOINTS[next] <= ev.t) {
        vi.setSystemTime(CHECKPOINTS[next]);
        seen.push({ at: CHECKPOINTS[next], b: await board() });
        next++;
      }
      vi.setSystemTime(ev.t);
      if (ev.kind === 'pos') {
        const { body, s } = phoneBody(ev.r, ev.t);
        const res = await post(POSITION, ev.r.id, body);
        statuses[`pos:${res.status}`] = (statuses[`pos:${res.status}`] ?? 0) + 1;
        if (res.status === 200 && res.body.resumed) {
          // The phone adds the server's base to its own counters from now on.
          s.baseM = res.body.baseDistanceM; s.baseSec = res.body.baseElapsedSec; s.resumeNext = false;
        }
      } else {
        const res = await post(MANUAL as typeof POSITION, STAFF, { athleteId: ev.r.id, point: ev.point, time: clock(chipSec(ev.r, POINT_M[ev.point!])) });
        statuses[`chip:${res.status}`] = (statuses[`chip:${res.status}`] ?? 0) + 1;
      }
    }
    while (next < CHECKPOINTS.length) {
      vi.setSystemTime(CHECKPOINTS[next]);
      seen.push({ at: CHECKPOINTS[next], b: await board() });
      next++;
    }

    // Every write went through: no 4xx/5xx from either route.
    expect(Object.keys(statuses).filter((k) => !k.endsWith(':200'))).toEqual([]);
    expect(statuses['chip:200']).toBe(25 * TYPED.length);
    expect(seen).toHaveLength(5);

    for (const { at, b } of seen) {
      expect(b.enabled).toBe(true);
      expect(b.runners).toHaveLength(25);
      for (const r of runners) {
        const row = b.runners.find((x) => x.athleteId === r.id)!;
        // Splits on the board = the chip times typed by now (2 min after each mat).
        const typed = TYPED.filter((p) => r.startMs + chipSec(r, POINT_M[p]) * 1000 + 120_000 <= at);
        expect(row.splits.filter((s) => s.point !== 'start').map((s) => s.point), `${r.name} @${(at - GUN) / 60000}min`).toEqual(typed);
        for (const s of row.splits.filter((x) => x.point !== 'start')) expect(s.elapsedSec).toBe(chipSec(r, POINT_M[s.point as PointKey]));
        expect(row.state).toBe(typed.includes('finish') ? 'finished' : typed.length ? 'running' : 'not_started');
        if (typed.length && !typed.includes('finish')) expect(row.predictedSec).not.toBeNull();
        // The fan opted in to the map: inside the window every runner who has started has a position,
        // within one cadence of where they really are (the restarted phone continues its track, minus its offline gap).
        if (at >= r.startMs + CADENCE_SEC * 1000 && at < finishMs(r)) {
          expect(row.position, `${r.name} position`).not.toBeNull();
          const truth = trueGpsM(r, at);
          const slack = (CADENCE_SEC * 1000) / r.paceSecPerKm * GPS + 5;
          // Lost on a restart: from the last point before the reboot (≤ one cadence) to the new session's start.
          const gap = r.restartAt && at > r.restartAt ? ((RESTART_OFF_MS / 1000 + CADENCE_SEC) / r.paceSecPerKm) * 1000 * GPS : 0;
          expect(row.position!.distanceM, `${r.name} distance`).toBeGreaterThanOrEqual(Math.floor(truth - slack - gap - 5));
          expect(row.position!.distanceM).toBeLessThanOrEqual(Math.ceil(truth + 5));
        }
      }
    }

    // Final results: everyone finished, the board's finish = the typed chip time, ordered by it.
    const final = seen[seen.length - 1].b;
    expect(final.runners.every((x) => x.state === 'finished')).toBe(true);
    const byTime = [...final.runners].sort((a, b) => (a.lastSec ?? 0) - (b.lastSec ?? 0)).map((x) => x.name);
    const expected = [...runners].sort((a, b) => chipSec(a, RACE_M) - chipSec(b, RACE_M)).map((r) => r.name);
    expect(byTime).toEqual(expected);
    for (const r of runners) expect(final.runners.find((x) => x.athleteId === r.id)!.lastSec).toBe(chipSec(r, RACE_M));
    // A finisher card for every runner carrying the chip time, and no push (push_enabled off = a
    // silent rehearsal). Counted by author: the in-memory DB can't evaluate the `payload->>` twin
    // filter postFinisherCard uses to update instead of insert, so it may hold a copy per writer.
    const cards = db.tables.feed_items.filter((f) => (f.payload as { kind?: string } | null)?.kind === 'race_result');
    expect(new Set(cards.map((f) => f.author_athlete_id)).size).toBe(25);
    for (const f of cards) expect((f.payload as { chipSec: number }).chipSec).toBe(chipSec(runners.find((r) => r.id === f.author_athlete_id)!, RACE_M));
    expect(pushes).toHaveLength(0);
  });
});
