import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/athletes/weekly-volume', () => ({
  fetchWeeklyVolume: async () => ({
    byAthlete: new Map([['a', [{ meters: 40000 }, { meters: 60000 }, ...Array.from({ length: 6 }, () => ({ meters: 0 }))]]]),
  }),
}));

import { eventDistanceM, goalOptions, chosenBand, loadPaceGroups, loadRunnerData } from '@/lib/events/runner-data';
import type { EventBlock } from '@/lib/events/lifecycle';

const block = (kind: string, config: Record<string, unknown>): EventBlock =>
  ({ kind, position: 0, enabled: true, config }) as unknown as EventBlock;

const goalBlock = block('questionnaire', {
  questions: [
    { id: 'q0', type: 'text' },
    { id: 'q1', type: 'goal_band', options: [{ id: 'a', label: 'Sub 2:00', minSec: 6000, maxSec: 7200 }] },
  ],
});

describe('eventDistanceM', () => {
  it('prefers the countdown block distance', () => {
    expect(eventDistanceM({ distances: ['10K'] }, [block('countdown_distance_goal', { distanceM: 21097.5 })])).toBe(21097.5);
  });
  it('ignores a non-positive or non-numeric block distance and uses the first chip', () => {
    expect(eventDistanceM({ distances: ['Half marathon'] }, [block('countdown_distance_goal', { distanceM: 0 })])).toBe(21097.5);
    expect(eventDistanceM({ distances: ['marathon'] }, [block('countdown_distance_goal', { distanceM: 'x' })])).toBe(42195);
  });
  it('is null with nothing to go on', () => {
    expect(eventDistanceM({}, [])).toBeNull();
    expect(eventDistanceM({ distances: [] }, [])).toBeNull();
  });
});

describe('goalOptions / chosenBand', () => {
  it('finds the goal_band question and its options', () => {
    expect(goalOptions([goalBlock])?.questionId).toBe('q1');
    expect(goalOptions([block('countdown_distance_goal', {})])).toBeNull();
  });
  it('resolves the chosen band, or null when unanswered or unknown', () => {
    expect(chosenBand([goalBlock], { q1: 'a' })).toEqual({ minSec: 6000, maxSec: 7200, label: 'Sub 2:00' });
    expect(chosenBand([goalBlock], { q1: 'zzz' })).toBeNull();
    expect(chosenBand([goalBlock], null)).toBeNull();
    expect(chosenBand([], { q1: 'a' })).toBeNull();
  });
});

function pgDb(res: { data?: unknown; error?: unknown }) {
  const c: Record<string, unknown> = {};
  c.select = () => c; c.eq = () => c;
  c.order = () => Promise.resolve({ data: res.data ?? null, error: res.error ?? null });
  return { from: () => c } as never;
}

describe('loadPaceGroups', () => {
  it('maps rows to PaceGroup', async () => {
    const r = await loadPaceGroups(pgDb({ data: [{ id: 'g1', label: 'A', target_pace_sec_per_km: 300 }] }), 'e1');
    expect(r).toEqual([{ id: 'g1', label: 'A', targetPaceSecPerKm: 300 }]);
  });
  it('is null while the table is unpasted, and throws on other errors', async () => {
    expect(await loadPaceGroups(pgDb({ error: { code: '42P01', message: 'x' } }), 'e1')).toBeNull();
    await expect(loadPaceGroups(pgDb({ error: { code: '500', message: 'boom' } }), 'e1')).rejects.toBeTruthy();
  });
});

describe('loadRunnerData', () => {
  it('answers nulls for every id and queries nothing for an empty list', async () => {
    const empty = await loadRunnerData({ from: () => { throw new Error('no query'); } } as never, []);
    expect(empty.size).toBe(0);
  });
  it('snaps the latest half to the official distance and keeps the newest', async () => {
    const rows = [
      { athlete_id: 'a', start_time: '2026-11-01T08:00:00Z', distance: 21300, duration: 5400, activity_type: 'running' },
      { athlete_id: 'a', start_time: '2026-05-01T08:00:00Z', distance: 42500, duration: 12000, activity_type: 'running' },
      { athlete_id: 'b', start_time: '2026-10-01T08:00:00Z', distance: 25000, duration: 7000, activity_type: 'running' },
    ];
    const c: Record<string, unknown> = {};
    for (const k of ['select', 'in', 'gte', 'order']) c[k] = () => c;
    c.limit = () => Promise.resolve({ data: rows, error: null });
    const out = await loadRunnerData({ from: () => c } as never, ['a', 'b', 'c'], new Date('2026-12-19T10:00:00Z'));
    expect(out.get('a')?.latestResult).toEqual({ distanceM: 21097.5, timeSec: 5400, date: '2026-11-01' });
    expect(out.get('b')?.latestResult).toBeNull(); // 25 km is neither a half nor a full
    expect(out.get('c')?.latestResult).toBeNull();
    // (40 + 60 km) / 8 completed weeks, rest weeks counted as 0
    expect(out.get('a')?.avgWeeklyKm8w).toBe(12.5);
    expect(out.get('b')?.avgWeeklyKm8w).toBeNull();
  });
});
