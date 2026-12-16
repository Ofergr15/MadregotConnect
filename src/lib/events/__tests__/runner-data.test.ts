import { describe, it, expect } from 'vitest';
import { eventDistanceM, goalOptions, chosenBand, loadPaceGroups } from '../runner-data';
import type { EventBlock } from '../lifecycle';

const block = (kind: string, config: Record<string, unknown> = {}): EventBlock =>
  ({ kind, position: 0, enabled: true, config }) as EventBlock;

const questionnaire = block('questionnaire', {
  questions: [
    { id: 'q1', type: 'text' },
    { id: 'q2', type: 'goal_band', options: [{ id: 'a', label: 'Sub 2:00', minSec: 6600, maxSec: 7200 }] },
  ],
});

describe('eventDistanceM', () => {
  it('prefers the countdown block distance', () => {
    expect(eventDistanceM({ distances: ['10K'] }, [block('countdown_distance_goal', { distanceM: 21097.5 })])).toBe(21097.5);
  });
  it('falls back to the first distance chip when the block value is unusable', () => {
    expect(eventDistanceM({ distances: ['Half marathon'] }, [block('countdown_distance_goal', { distanceM: 'x' })])).toBe(21097.5);
    expect(eventDistanceM({ distances: ['10K'] }, [block('countdown_distance_goal', { distanceM: -5 })])).toBe(10000);
  });
  it('is null with no block and no distances', () => {
    expect(eventDistanceM({}, [])).toBeNull();
    expect(eventDistanceM({ distances: [] }, [])).toBeNull();
  });
});

describe('goalOptions / chosenBand', () => {
  it('finds the goal_band question', () => {
    expect(goalOptions([questionnaire])?.questionId).toBe('q2');
  });
  it('is null without a questionnaire or goal question', () => {
    expect(goalOptions([])).toBeNull();
    expect(goalOptions([block('questionnaire', { questions: [{ id: 'q1', type: 'text' }] })])).toBeNull();
    expect(goalOptions([block('questionnaire')])).toBeNull();
  });
  it('resolves the band the runner picked', () => {
    expect(chosenBand([questionnaire], { q2: 'a' })).toEqual({ minSec: 6600, maxSec: 7200, label: 'Sub 2:00' });
  });
  it('is null for no answers, an unknown option, or no question', () => {
    expect(chosenBand([questionnaire], null)).toBeNull();
    expect(chosenBand([questionnaire], { q2: 'zzz' })).toBeNull();
    expect(chosenBand([], { q2: 'a' })).toBeNull();
  });
});

function paceClient(result: { data?: unknown; error?: { code?: string; message?: string } | null }) {
  const b: any = { select: () => b, eq: () => b, order: () => Promise.resolve(result) };
  return { from: () => b } as any;
}

describe('loadPaceGroups', () => {
  it('maps rows to PaceGroup', async () => {
    const db = paceClient({ data: [{ id: 'g1', label: '4:30', target_pace_sec_per_km: 270, position: 0 }], error: null });
    expect(await loadPaceGroups(db, 'e1')).toEqual([{ id: 'g1', label: '4:30', targetPaceSecPerKm: 270 }]);
  });
  it('returns an empty list for no rows', async () => {
    expect(await loadPaceGroups(paceClient({ data: null, error: null }), 'e1')).toEqual([]);
  });
  it('returns null while the table is unpasted', async () => {
    expect(await loadPaceGroups(paceClient({ data: null, error: { code: '42P01', message: 'relation does not exist' } }), 'e1')).toBeNull();
  });
  it('rethrows any other error', async () => {
    const err = { code: '500', message: 'boom' };
    await expect(loadPaceGroups(paceClient({ data: null, error: err }), 'e1')).rejects.toBe(err);
  });
});
