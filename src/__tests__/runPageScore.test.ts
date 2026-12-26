import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import type { FeedPlanVerdict } from '@/lib/feed/plan-verdicts';

/**
 * The push after a run names a score only when the run's page shows that same number. The page is the app's
 * (ScoreRingRule.swift): no score for an easy run, a lower one for a run cut short.
 */

const load = vi.fn();
vi.mock('@/lib/feed/plan-verdicts', () => ({ loadFeedPlanVerdicts: (...a: unknown[]) => load(...a) }));

const { isSettled, runPageScore, scoreShown } = await import('@/lib/plan-execution/run-page-score');

const verdict = (over: Partial<FeedPlanVerdict> = {}): FeedPlanVerdict => ({
  activityId: 'run', status: 'graded', score: 92, direction: 'on_target', workoutName: 'w',
  plannedKm: 10, plannedType: 'tempo', mainBlock: null, reps: null, blockPaceSec: null, targetPaceSec: null, ...over,
});
const SHOWN = { score: 92, direction: 'on_target' };

describe('scoreShown', () => {
  it.each(['intervals', 'tempo', 'fartlek', 'long_run'] as const)('%s: the score', (plannedType) => {
    expect(scoreShown(verdict({ plannedType }), 10)).toEqual(SHOWN);
  });

  it.each(['easy', 'progressive', 'rest', null] as const)('%s: none', (plannedType) => {
    expect(scoreShown(verdict({ plannedType: plannedType as FeedPlanVerdict['plannedType'] }), 10)).toBeNull();
  });

  it.each([
    ['not graded', { status: 'ungraded' as const }], ['no number', { score: null }], ['no direction', { direction: 'unknown' as const }],
  ])('%s: none', (_n, over) => { expect(scoreShown(verdict(over), 10)).toBeNull(); });

  it('a run cut short: none under 85% of the plan, the score from there', () => {
    expect(scoreShown(verdict(), 8.4)).toBeNull();
    expect(scoreShown(verdict(), 8.5)).toEqual(SHOWN);
    expect(scoreShown(verdict({ plannedKm: null }), 2)).toEqual(SHOWN); // no planned distance: never short
  });

  it('recorded in pieces: read with the km of them all, as the page is', () => {
    expect(scoreShown(verdict(), 6)).toBeNull();
    expect(scoreShown(verdict({ togetherKm: 10, togetherPieces: 3 }), 6)).toEqual(SHOWN);
    expect(scoreShown(verdict({ togetherKm: 8, togetherPieces: 2 }), 6)).toBeNull();   // short even together
    const range = { plannedKm: 10.5, plannedKmMin: 8, plannedKmMax: 13 };
    expect(scoreShown(verdict({ ...range, togetherKm: 8, togetherPieces: 2 }), 6)).toEqual(SHOWN);
  });

  it('a session with a main block is read by it: cut short there, or whole beside a warm-up saved on its own', () => {
    expect(scoreShown(verdict({ plannedKm: 14, mainBlock: { plannedKm: 10, ranKm: 6 } }), 14)).toBeNull();
    expect(scoreShown(verdict({ plannedKm: 14, mainBlock: { plannedKm: 10, ranKm: 10 } }), 10)).toEqual(SHOWN);
    expect(scoreShown(verdict({ plannedKm: 14, mainBlock: { plannedKm: null, ranKm: 10 } }), 10)).toBeNull();
  });

  it('a range the coach wrote: its short end is enough', () => {
    const range = { plannedKm: 10.5, plannedKmMin: 8, plannedKmMax: 13 };
    expect(scoreShown(verdict(range), 8)).toEqual(SHOWN);
    expect(scoreShown(verdict(range), 7.5)).toBeNull();
    // A block as long as the range's far end is the whole workout, not a part 8 km is short of.
    expect(scoreShown(verdict({ ...range, mainBlock: { plannedKm: 13, ranKm: 8 } }), 8)).toEqual(SHOWN);
  });
});

describe('isSettled: the page has all it grades by', () => {
  const plain = [{ distance: 1000, duration: 300 }];
  const stamped = [{ distance: 1000, duration: 300, wktStepIndex: 0 }];
  it.each([
    ['laps, no watch workout', { laps: plain }, true],
    ['a watch workout with its steps', { laps: stamped, garmin_workout_id: 7, executed_workout: { steps: [] } }, true],
    ['no laps read yet', { laps: null }, false],
    ['none found', { laps: [] }, false],
    ['a watch workout whose steps were not read', { laps: stamped, garmin_workout_id: 7, executed_workout: null }, false],
    ['a watch workout whose laps are not stamped', { laps: plain, garmin_workout_id: 7, executed_workout: { steps: [] } }, false],
  ])('%s', (_n, row, want) => { expect(isSettled(row)).toBe(want); });
});

describe('runPageScore', () => {
  let db: ReturnType<typeof createMemoryDb>;
  const series = { t: [0, 1, 2], d: [0, 3, 6] };
  beforeEach(() => {
    load.mockReset().mockResolvedValue(new Map([['run', verdict()]]));
    db = createMemoryDb({
      schema: {
        athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'laps', 'garmin_workout_id', 'executed_workout'],
        activity_streams: ['activity_id', 'series', 'sample_count', 'interval_sec', 'metrics', 'laps'],
      },
    });
    db.tables.athlete_activities.push({ id: 'run', athlete_id: 'me', activity_type: 'running', start_time: '2026-09-09T06:00:00', distance: 10000, laps: [{ distance: 1000, duration: 300 }], garmin_workout_id: null });
    db.tables.activity_streams.push({ activity_id: 'run', series });
  });
  const ask = (id = 'run') => runPageScore(db.client as never, id);

  it("asks as the runner, with the page's stream, and answers what is shown", async () => {
    expect(await ask()).toEqual(SHOWN);
    expect(load).toHaveBeenCalledWith(db.client, [expect.objectContaining({ id: 'run' })], { athleteId: 'me', isStaff: false }, { stream: series });
  });

  it('none for a short run, an unsettled one, one with no verdict, or one that is not there', async () => {
    db.tables.athlete_activities[0].distance = 6000;
    expect(await ask()).toBeNull();
    db.tables.athlete_activities[0].distance = 10000;
    load.mockResolvedValueOnce(new Map());
    expect(await ask()).toBeNull();
    expect(await ask('nobody')).toBeNull();
    load.mockClear();
    db.tables.athlete_activities[0].laps = null;
    expect(await ask()).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});
