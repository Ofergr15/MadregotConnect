import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ERROR_WINDOW_MS, raceDayStatus, type StatusRunnerInput } from '@/lib/race-live/status';
import { STALE_MS } from '@/lib/race-live/viewer';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';

/** Task 241: the staff race-day screen — runners, stale/finished counts, errors of the last 10 min. */

const NOW = Date.parse('2026-12-06T09:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const runner = (o: Partial<StatusRunnerInput> = {}): StatusRunnerInput => ({
  athleteId: uid(), name: 'R', bib: null, optOut: false, splits: [], position: null, livetrackState: null, livetrackPolledAt: null, ...o,
});

describe('raceDayStatus', () => {
  it('counts every state with the viewer rules; stale is a subset of running', () => {
    const r = raceDayStatus({
      nowMs: NOW,
      poller: null,
      runners: [
        runner({ name: 'fresh', splits: [{ point: 'start', elapsedSec: 0 }], position: { distanceM: 12_000, elapsedSec: 3600, at: iso(30_000) } }),
        runner({ name: 'stale', splits: [{ point: 'start', elapsedSec: 0 }], position: { distanceM: 9_000, elapsedSec: 3000, at: iso(STALE_MS + 60_000) } }),
        runner({ name: 'split', splits: [{ point: 'start', elapsedSec: 0 }, { point: '10k', elapsedSec: 2900 }] }),
        runner({ name: 'done', splits: [{ point: 'start', elapsedSec: 0 }, { point: 'finish', elapsedSec: 12_000 }] }),
        runner({ name: 'gps', position: { distanceM: 42_400, elapsedSec: 12_500, at: iso(10_000) } }),
        runner({ name: 'home' }),
        runner({ name: 'hidden', optOut: true, position: { distanceM: 5_000, elapsedSec: 1500, at: iso(1000) } }),
      ],
    });
    expect(r.counts).toEqual({ sharing: 6, optedOut: 1, notStarted: 1, running: 3, stale: 1, finished: 1, gpsFinished: 1 });
    // problems first, finished last; the opted-out runner is a count only
    expect(r.runners.map((x) => x.name)).toEqual(['stale', 'fresh', 'split', 'home', 'gps', 'done']);
    expect(r.runners[0].line).toMatchObject({ kind: 'position', stale: true });
  });

  it('errors: only the last 10 min, poller only while it is failing, newest first', () => {
    const r = raceDayStatus({
      nowMs: NOW,
      poller: { last_polled_at: iso(60_000), last_error: 'HTTP 503', fail_count: 2 },
      runners: [
        runner({ name: 'A', livetrackState: 'error:404', livetrackPolledAt: iso(30_000) }),
        runner({ name: 'B', livetrackState: 'error:401', livetrackPolledAt: iso(ERROR_WINDOW_MS + 1000) }),
        runner({ name: 'C', livetrackState: 'active', livetrackPolledAt: iso(1000) }),
        runner({ name: 'D', optOut: true, livetrackState: 'error:500', livetrackPolledAt: iso(1000) }),
      ],
    });
    expect(r.errors.map((e) => [e.source, e.name])).toEqual([['livetrack', 'A'], ['poller', null]]);
    expect(r.errors[1].message).toContain('HTTP 503');
    // recovered poller (fail_count 0) or an old error → nothing
    expect(raceDayStatus({ nowMs: NOW, runners: [], poller: { last_polled_at: iso(1000), last_error: 'old', fail_count: 0 } }).errors).toEqual([]);
    expect(raceDayStatus({ nowMs: NOW, runners: [], poller: { last_polled_at: iso(ERROR_WINDOW_MS + 1), last_error: 'x', fail_count: 4 } }).errors).toEqual([]);
  });
});

describe('the race-day screen is staff-only', () => {
  it('the layout gate locks members out', () => {
    expect(isStaffOnlyPath('/dashboard/race-day/abc')).toBe(true);
    expect(mayOpenStaffPage({ role: 'runner' }, '/dashboard/race-day/abc')).toBe(false);
    expect(mayOpenStaffPage({ role: 'coach' }, '/dashboard/race-day/abc')).toBe(true);
    // the members' viewer stays open
    expect(isStaffOnlyPath('/dashboard/race-live/abc')).toBe(false);
  });
});

// ── the route ────────────────────────────────────────────────────────────────
const EVENT = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { GET } = await import('@/app/api/race-live/[eventId]/status/route');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const as = (c: Record<string, unknown> | null) => resolveVerifiedCaller.mockResolvedValue(
  c ? { denied: null, caller: { athleteId: uid(), isStaff: false, isSuperUser: false, ...c } } : { denied: new Response(null, { status: 401 }), caller: null });

describe('GET /api/race-live/{eventId}/status', () => {
  const SHARER = uid();
  const HIDER = uid();
  const setWindow = (open: boolean) => {
    const now = Date.now();
    db.tables.race_live_config[0].poll_from = new Date(now + (open ? -3600_000 : 3600_000)).toISOString();
    db.tables.race_live_config[0].poll_to = new Date(now + 7 * 3600_000).toISOString();
  };
  beforeEach(() => {
    db = createMemoryDb({
      schema: {
        race_live_config: ['event_id', 'active', 'poll_from', 'poll_to', 'last_polled_at', 'last_error', 'fail_count'],
        race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'livetrack_state', 'livetrack_polled_at'],
        race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec'],
        race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
        athletes: ['id', 'name'],
      },
    });
    const now = Date.now();
    db.tables.race_live_config.push({ event_id: EVENT, active: true, poll_from: null, poll_to: null, last_polled_at: null, last_error: null, fail_count: 0 });
    setWindow(true);
    db.tables.athletes.push({ id: SHARER, name: 'Dana' }, { id: HIDER, name: 'Secret' });
    db.tables.race_entries.push(
      { event_id: EVENT, athlete_id: SHARER, bib: '12', live_opt_out: false, livetrack_state: null, livetrack_polled_at: null },
      { event_id: EVENT, athlete_id: HIDER, bib: '13', live_opt_out: true, livetrack_state: 'error:404', livetrack_polled_at: new Date(now).toISOString() },
    );
    db.tables.race_splits.push({ event_id: EVENT, athlete_id: SHARER, point: 'start', elapsed_sec: 0 }, { event_id: EVENT, athlete_id: HIDER, point: 'start', elapsed_sec: 0 });
    db.tables.race_positions.push(
      { event_id: EVENT, athlete_id: SHARER, lat: 39.47, lon: -0.37, distance_m: 8000, elapsed_sec: 2700, at: new Date(now - 20_000).toISOString() },
      { event_id: EVENT, athlete_id: HIDER, lat: 39.48, lon: -0.36, distance_m: 9000, elapsed_sec: 2800, at: new Date(now - 20_000).toISOString() },
    );
  });

  it('401 without a session, 403 for a member', async () => {
    as(null);
    expect((await GET(new Request('http://x') as never, ctx)).status).toBe(401);
    as({});
    expect((await GET(new Request('http://x') as never, ctx)).status).toBe(403);
  });

  it('staff get sharing runners with distance + age only; an opted-out runner is a count, nothing more', async () => {
    as({ isStaff: true });
    const res = await GET(new Request('http://x') as never, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.windowOpen).toBe(true);
    expect(body.counts).toMatchObject({ sharing: 1, optedOut: 1, running: 1, stale: 0 });
    expect(body.runners).toHaveLength(1);
    expect(body.runners[0]).toMatchObject({ athleteId: SHARER, name: 'Dana', bib: '12', line: { kind: 'position' } });
    const text = JSON.stringify(body);
    expect(text).not.toContain('Secret');
    expect(text).not.toContain(HIDER);
    // The place, not the clock: a time such as 15:32:39.497Z also holds 39.4.
    expect(text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '')).not.toContain('39.4');
    expect(body.errors).toEqual([]);
  });

  it('outside the race window no position is read', async () => {
    setWindow(false);
    as({ isSuperUser: true });
    const body = await (await GET(new Request('http://x') as never, ctx)).json();
    expect(body.windowOpen).toBe(false);
    expect(body.runners[0].line.kind).toBe('last_split');
    expect(db.log.some((q: { table: string }) => q.table === 'race_positions')).toBe(false);
  });
});
