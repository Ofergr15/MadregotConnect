import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { liveBoard } from '@/lib/race-live/server';
import { loadRaceResults } from '@/lib/race-live/results';
import { createBoardGuard } from '@/lib/race-live/load-guard';

// Q29-4: a supabase read that answers { error } (timeout, 5xx) is not "no rows". It used to give a
// fresh 200 "nobody tracked" board that overwrote the good snapshot, and results without the
// Garmin/Strava times. Now every read throws on error: the guard serves the last snapshot, the
// routes answer 503 with a fixed message.

const EVENT = uid();
const RUNNER = uid();
const DB_TEXT = 'canceling statement due to statement timeout on athlete_activities';

let db: ReturnType<typeof createMemoryDb>;
const failing = new Set<string>();

/** The memory db, except the tables in `failing` answer every query with an error. */
function client() {
  return {
    from(table: string) {
      if (!failing.has(table)) return (db.client as any).from(table);
      const res = { data: null, error: { code: '57014', message: DB_TEXT } };
      const q: any = new Proxy({}, {
        get: (_t, k) => (k === 'then' ? (r: any, j: any) => Promise.resolve(res).then(r, j) : k === 'maybeSingle' ? async () => res : () => q),
      });
      return q;
    },
  } as any;
}

beforeEach(() => {
  failing.clear();
  db = createMemoryDb({
    schema: {
      events: ['id', 'date'],
      race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elapsed_duration', 'garmin_activity_id', 'strava_activity_id', 'activity_type'],
    },
  } as any);
  db.tables.events.push({ id: EVENT, date: '2026-12-06' });
  db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, last_polled_at: null, poll_from: null, poll_to: null });
  db.tables.race_entries.push({ event_id: EVENT, athlete_id: RUNNER, bib: '1', live_opt_out: false, goal_sec: 10_800 });
  db.tables.athletes.push({ id: RUNNER, name: 'Runner', avatar_url: null });
  db.tables.race_splits.push(
    { event_id: EVENT, athlete_id: RUNNER, point: 'start', elapsed_sec: 0, source: 'manual' },
    { event_id: EVENT, athlete_id: RUNNER, point: 'finish', elapsed_sec: 11_000, source: 'manual' },
  );
  db.tables.athlete_activities.push({ id: uid(), athlete_id: RUNNER, start_time: '2026-12-06T08:16:00', distance: 42_350, duration: 10_790, elapsed_duration: 10_842, garmin_activity_id: 99, strava_activity_id: null, activity_type: 'running' });
});

describe('liveBoard on a failed read (Q29-4)', () => {
  it.each(['race_entries', 'race_splits', 'athletes', 'race_live_config'])('throws when %s answers with an error', async (t) => {
    failing.add(t);
    await expect(liveBoard(client(), EVENT, RUNNER)).rejects.toThrow(/race-live read failed/);
  });

  it('a table a migration has not created yet still reads as empty', async () => {
    const b = await liveBoard(createMemoryDb({ schema: { race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'], race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'], athletes: ['id'] } } as any).client as any, EVENT, null);
    expect(b.runners).toEqual([]);
  });

  it('the guard serves the last snapshot and never overwrites it with the failed read', async () => {
    let t = Date.parse('2026-12-06T08:00:00Z');
    const g = createBoardGuard<any>({ now: () => t });
    const run = () => g.board(RUNNER, EVENT, () => liveBoard(client(), EVENT, RUNNER, t), () => liveBoard(client(), EVENT, null, t));
    const first = await run();
    expect(first.kind).toBe('fresh');
    failing.add('race_splits');
    t += 20_000;
    const second = await run();
    expect(second.kind).toBe('cached');
    expect((second as any).board.runners).toHaveLength(1);
    expect((second as any).board.runners[0].state).toBe('finished');
    t += 20_000;
    const third = await run();
    expect(third.kind).toBe('cached');
    expect((third as any).snapshotAt).toBe((second as any).snapshotAt);
  });
});

describe('loadRaceResults on a failed read (Q29-4)', () => {
  it('reads the Garmin time when the reads succeed', async () => {
    const r = await loadRaceResults(client(), EVENT, null);
    expect(r.runners[0].activity?.source).toBe('garmin');
  });

  it.each(['athlete_activities', 'race_splits', 'race_entries', 'events', 'athletes'])('throws, rather than dropping data, when %s fails', async (t) => {
    failing.add(t);
    await expect(loadRaceResults(client(), EVENT, null)).rejects.toThrow();
  });
});

vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: RUNNER, isStaff: true, isSuperUser: false } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));

describe('results route on a failed read', () => {
  it('answers 503 with a fixed message, never the database text', async () => {
    const { GET } = await import('@/app/api/race-live/[eventId]/results/route');
    failing.add('athlete_activities');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await GET(new Request('http://x') as any, { params: Promise.resolve({ eventId: EVENT }) });
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain('timeout');
    expect(text).not.toContain('athlete_activities');
    err.mockRestore();
  });
});
