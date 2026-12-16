import { describe, it, expect } from 'vitest';
import { GOAL_RACE, goalRaceProgress } from '@/lib/goal-race';

const DAY = 86_400_000;
const WEEK = 7 * DAY;

describe('goalRaceProgress', () => {
  it('floors the days left rather than rounding', () => {
    const now = GOAL_RACE.date.getTime() - 1.8 * DAY;
    expect(goalRaceProgress(now).days).toBe(1);
  });

  it('is 0 days on race day and after it', () => {
    expect(goalRaceProgress(GOAL_RACE.date.getTime()).days).toBe(0);
    expect(goalRaceProgress(GOAL_RACE.date.getTime() + 30 * DAY).days).toBe(0);
  });

  it('is week 0 before the block starts and week 1 on its first day', () => {
    expect(goalRaceProgress(GOAL_RACE.blockStart.getTime() - DAY).week).toBe(0);
    expect(goalRaceProgress(GOAL_RACE.blockStart.getTime()).week).toBe(1);
    expect(goalRaceProgress(GOAL_RACE.blockStart.getTime() + WEEK).week).toBe(2);
  });

  it('clamps the week to totalWeeks and reports it', () => {
    const late = goalRaceProgress(GOAL_RACE.blockStart.getTime() + 40 * WEEK);
    expect(late.week).toBe(GOAL_RACE.totalWeeks);
    expect(late.totalWeeks).toBe(GOAL_RACE.totalWeeks);
  });
});
