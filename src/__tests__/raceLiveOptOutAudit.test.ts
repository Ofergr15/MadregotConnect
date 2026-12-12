// Task 302 — the spectator surfaces never carry an opted-out runner's name, wherever a name appears:
//   live board (fresh, the shared no-viewer board, and every cached board), results, staff status,
//   milestone push / finisher card. The runner themself still sees their own row.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { createBoardGuard, raceBoardGuard, VIEWER_LIMIT } from '@/lib/race-live/load-guard';
import { withoutOptedOut } from '@/lib/race-live/server';
import { resetSpectatorCache, snapshotStats } from '@/lib/race-live/spectator';

const EVENT = uid();
const RUNNER = uid();
const FAN = uid();
const HIDDEN = uid();
const LATE = uid(); // opts out mid-race

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  mayActFor: (c: { athleteId: string | null; isStaff: boolean }, id: string) => c.isStaff || c.athleteId === id,
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET: BOARD } = await import('@/app/api/race-live/[eventId]/route');
const { GET: RESULTS } = await import('@/app/api/race-live/[eventId]/results/route');
const { GET: STATUS } = await import('@/app/api/race-live/[eventId]/status/route');
const { PUT: ENTRIES } = await import('@/app/api/race-live/[eventId]/entries/route');

const START = Date.parse('2026-12-06T07:15:00Z');
const as = (athleteId: string | null, isStaff = false) =>
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId, isStaff, isSuperUser: false, role: isStaff ? 'coach' : 'runner', email: 'x' } });
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const getBoard = async () => (await BOARD(new Request('http://x') as never, ctx)).json();
const names = (b: { runners: Array<{ name: string }> }) => b.runners.map((r) => r.name).sort();

beforeEach(() => {
  raceBoardGuard.reset();
  resetSpectatorCache();
  vi.useFakeTimers();
  vi.setSystemTime(START);
  db = createMemoryDb({
    schema: {
      events: ['id', 'date'],
      race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to', 'last_error', 'fail_count'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state', 'livetrack_polled_at', 'updated_at'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elapsed_duration', 'garmin_activity_id', 'strava_activity_id', 'activity_type'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
    },
    unique: { race_entries: [['event_id', 'athlete_id']], race_positions: [['event_id', 'athlete_id']], race_map_viewers: [['event_id', 'athlete_id']] },
  });
  db.tables.events.push({ id: EVENT, date: '2026-12-06' });
  db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, last_polled_at: null, poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:30:00Z', last_error: null, fail_count: 0 });
  for (const [id, bib, out] of [[RUNNER, '1', false], [HIDDEN, '2', true], [LATE, '3', false]] as const) {
    db.tables.race_entries.push({ event_id: EVENT, athlete_id: id, bib, live_opt_out: out, goal_sec: 10800, livetrack_url: null, livetrack_state: null, livetrack_polled_at: null });
    db.tables.race_splits.push({ event_id: EVENT, athlete_id: id, point: 'start', elapsed_sec: 0, source: 'manual', recorded_at: new Date(START).toISOString() });
  }
  db.tables.athletes.push(
    { id: RUNNER, name: 'Runner', avatar_url: null }, { id: FAN, name: 'Fan', avatar_url: null },
    { id: HIDDEN, name: 'Hidden', avatar_url: null }, { id: LATE, name: 'Late', avatar_url: null },
  );
  db.tables.race_map_viewers.push({ event_id: EVENT, athlete_id: FAN });
  db.tables.race_positions.push({ event_id: EVENT, athlete_id: HIDDEN, lat: 39.48, lon: -0.36, distance_m: 9000, elapsed_sec: 2800, at: new Date(START).toISOString() });
});

describe('task 302: an opted-out runner is absent from every spectator surface', () => {
  it('the live board: absent for a fan (name, id, position); present only on their own board', async () => {
    as(FAN);
    const fan = await getBoard();
    expect(names(fan)).toEqual(['Late', 'Runner']);
    const text = JSON.stringify(fan);
    expect(text).not.toContain('Hidden');
    expect(text).not.toContain(HIDDEN);
    expect(text).not.toContain('39.48');
    as(HIDDEN);
    const own = await getBoard();
    expect(own.runners.find((r: any) => r.athleteId === HIDDEN)).toMatchObject({ name: 'Hidden', isSelf: true, position: null });
  });

  it('opting out mid-race drops the runner from boards this instance had cached for other viewers', async () => {
    as(FAN);
    for (let i = 0; i < VIEWER_LIMIT; i++) await getBoard(); // the fan's board is cached, the limit is spent
    expect(names(await getBoard())).toEqual(['Late', 'Runner']); // served from the cache (viewer-limit)
    as(LATE);
    const put = await ENTRIES(new Request('http://x', { method: 'PUT', body: JSON.stringify({ liveOptOut: true }) }) as never, ctx);
    expect(put.status).toBe(200);
    as(FAN);
    const after = await getBoard();
    expect(JSON.stringify(after)).not.toContain('Late');
  });

  it('opting out drops the shared 5 s spectator snapshot too — the next fan poll is rebuilt without them', async () => {
    as(FAN);
    expect(names(await getBoard())).toEqual(['Late', 'Runner']);
    const builds = snapshotStats.builds;
    as(LATE);
    expect((await ENTRIES(new Request('http://x', { method: 'PUT', body: JSON.stringify({ liveOptOut: true }) }) as never, ctx)).status).toBe(200);
    as(FAN);
    const after = await getBoard(); // same instant: inside SNAPSHOT_TTL_MS, so only the forget forces a rebuild
    expect(snapshotStats.builds).toBe(builds + 1);
    expect(JSON.stringify(after)).not.toContain('Late');
  });

  it('a board cached on ANOTHER instance (no invalidation reached it) is rechecked before it is served', async () => {
    as(FAN);
    for (let i = 0; i < VIEWER_LIMIT; i++) await getBoard();
    // The opt-out was written by another instance: this guard still holds the old board.
    db.tables.race_entries.find((e: any) => e.athlete_id === LATE)!.live_opt_out = true;
    const served = await getBoard();
    expect(served.degraded).toBe('viewer-limit');
    expect(names(served)).toEqual(['Runner']);
  });

  it('results: absent for a fan, present for themself', async () => {
    as(FAN);
    const fan = await (await RESULTS(new Request('http://x') as never, ctx)).json();
    expect(JSON.stringify(fan)).not.toContain('Hidden');
    as(HIDDEN);
    const own = await (await RESULTS(new Request('http://x') as never, ctx)).json();
    expect(own.runners.map((r: any) => r.name)).toContain('Hidden');
  });

  it('staff race-day status: the opted-out runner is a count, never a name or a position', async () => {
    as(null, true);
    const body = await (await STATUS(new Request('http://x') as never, ctx)).json();
    expect(body.counts.optedOut).toBe(1);
    const text = JSON.stringify(body);
    expect(text).not.toContain('Hidden');
    expect(text).not.toContain('39.48');
  });
});

describe('withoutOptedOut + guard.forgetEvent', () => {
  const b = { runners: [{ athleteId: 'a' }, { athleteId: 'b' }] };
  it('drops opted-out rows except the viewer\'s own; no-op without any', () => {
    expect(withoutOptedOut(b, ['b'], null).runners).toEqual([{ athleteId: 'a' }]);
    expect(withoutOptedOut(b, ['b'], 'b').runners).toHaveLength(2);
    expect(withoutOptedOut(b, [], null)).toBe(b);
  });

  it('forgetEvent clears this event\'s cached boards only, and a shared build in flight is not kept', async () => {
    let t = 0;
    const g = createBoardGuard<{ runners: Array<{ position: null }>; v: number }>({ now: () => t });
    let v = 0;
    const own = vi.fn(async () => ({ runners: [], v: ++v }));
    await g.board('fan', 'e1', own, own);
    await g.board('fan', 'e2', own, own);
    own.mockRejectedValue(new Error('db down'));
    t = 1000;
    g.forgetEvent('e1');
    expect((await g.board('fan', 'e1', own, own)).kind).toBe('failed');
    expect((await g.board('fan', 'e2', own, own)).kind).toBe('cached');
  });
});
