import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { liveBoard } from '@/lib/race-live/server';

// The member board carries the gun time (race_start_at, migration 320) and the window end, so the apps count down to
// the real start and switch to results on time instead of hard-coding them. The gun time is public race information.
const EVENT = 'ev-1';
const tables = (withStart: boolean) => ({
  race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to', ...(withStart ? ['race_start_at'] : [])],
  race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
  race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
  race_positions: ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'],
  race_map_viewers: ['event_id', 'athlete_id'],
  athletes: ['id', 'name', 'avatar_url', 'group_id'],
  event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
});

describe('liveBoard startAt', () => {
  it('returns the gun time and the window end', async () => {
    const db = createMemoryDb({ schema: tables(true) } as any);
    db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, last_polled_at: null,
      poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:30:00Z', race_start_at: '2026-12-06T07:30:00Z' });
    const b = await liveBoard(db.client as any, EVENT, null, Date.parse('2026-12-06T08:00:00Z'));
    expect(b.startAt).toBe('2026-12-06T07:30:00Z');
    expect(b.windowEnd).toBe('2026-12-06T13:30:00Z');
  });

  it('is null (and the board still answers) before migration 320', async () => {
    const db = createMemoryDb({ schema: tables(false) } as any);
    db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, last_polled_at: null,
      poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:30:00Z' });
    const b = await liveBoard(db.client as any, EVENT, null, Date.parse('2026-12-06T08:00:00Z'));
    expect(b.startAt).toBeNull();
    expect(b.active).toBe(true);
  });
});
