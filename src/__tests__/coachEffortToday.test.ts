import { describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { effortOf, effortOfDay } from '@/lib/coach/effort-today';
import { runnerWithoutPain } from '@/lib/feedback/pain-view';
import type { RosterRunner } from '@/lib/coach/roster-server';

/** GET /api/coach/roster `effortToday`: how hard today's run was. Every staff member reads it, for every pack (owner's yes, 31.12.2026). */

const DAY = '2026-12-16';
const run = (n: number | null, distance = 8000, strava: number | null = null) => ({ athlete_id: 'a', distance, garmin_activity_id: n, strava_activity_id: strava });
const said = (n: number | null, difficulty: number | null, at = `${DAY}T08:00:00Z`) => ({ athlete_id: 'a', garmin_activity_id: n, difficulty, created_at: at });

describe('effortOf', () => {
  it('reads the answer about that run, the newest one', () => {
    expect(effortOf([run(1)], [said(1, 6), said(1, 8, `${DAY}T09:00:00Z`)])).toBe(8);
  });
  it('an answer written today about another run is not today\'s effort, nor is a day report with no run', () => {
    expect(effortOf([run(1)], [said(2, 9), said(null, 9)])).toBeNull();
  });
  it('several runs: the longest one that was answered', () => {
    expect(effortOf([run(1, 3000), run(2, 12000), run(3, 5000)], [said(1, 2), said(3, 7)])).toBe(7);
  });
  it('an answer given while only Strava had the run still counts', () => {
    expect(effortOf([run(77, 8000, 500)], [said(-500, 5)])).toBe(5);
  });
  it('only 1 to 10 is an answer', () => {
    expect(effortOf([run(1)], [said(1, 0), said(1, 11), said(1, null)])).toBeNull();
  });
});

describe('effortOfDay', () => {
  const db = () => {
    const mem = createMemoryDb({ schema: {
      athlete_activities: ['id', 'athlete_id', 'distance', 'garmin_activity_id', 'strava_activity_id'],
      workout_feedback: ['athlete_id', 'garmin_activity_id', 'difficulty', 'created_at'],
    } });
    mem.tables.athlete_activities.push({ id: 'r1', ...run(1) }, { id: 'r2', ...run(2), athlete_id: 'b' });
    mem.tables.workout_feedback.push(said(1, 9));
    return mem;
  };
  const runs = [{ id: 'r1', athlete_id: 'a' }, { id: 'r2', athlete_id: 'b' }];

  it('gives each runner their own answer, and null to whoever ran and did not answer', async () => {
    expect([...(await effortOfDay(db().client, DAY, runs))!]).toEqual([['a', 9], ['b', null]]);
  });
  it('a read that failed is not "did not answer"', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mem = createMemoryDb({ schema: { athlete_activities: ['id'] } });
    expect(await effortOfDay(mem.client, DAY, runs)).toBeNull();
    quiet.mockRestore();
  });
});

it('staff who may not see a runner\'s pain still see how hard the run was', () => {
  const r = { id: 'a', availability: 'active', pain: { date: DAY, detail: 'ברך', where: null, rpe: 9, repeat: false }, effortToday: 9, missedRun: 0, offBand: null, slowBand: null } as unknown as RosterRunner;
  expect(runnerWithoutPain(r)).toMatchObject({ pain: null, painHidden: true, effortToday: 9 });
});
