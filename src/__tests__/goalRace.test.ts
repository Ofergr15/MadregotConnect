import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { GOAL_RACE, goalRaceOver, goalRaceProgress } from '@/lib/goal-race';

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

describe('goalRaceOver', () => {
  it('race day is still on; the day after is over', () => {
    expect(goalRaceOver(GOAL_RACE.date.getTime() - DAY)).toBe(false);
    expect(goalRaceOver(GOAL_RACE.date.getTime() + DAY - 1)).toBe(false);
    expect(goalRaceOver(GOAL_RACE.date.getTime() + DAY + 1)).toBe(true);
  });

  it("the home's countdown is drawn only while it is not over", () => {
    const home = readFileSync('src/app/(app)/dashboard/page.tsx', 'utf8');
    expect(home).toMatch(/\{!goalRaceOver\(\) && <div[^>]*>\s*<p[^>]*>🏆/);
    expect(home.match(/🏆/g)).toHaveLength(1);
  });
});
