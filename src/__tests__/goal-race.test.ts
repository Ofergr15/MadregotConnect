import { afterEach, describe, expect, it, vi } from 'vitest';
import { GOAL_RACE, goalRaceProgress } from '@/lib/goal-race';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

// goalRace.test.ts holds the basic rules (floor, clamp, week 0/1). This file covers the exact
// boundaries, the constants agreeing with each other, and the default clock.

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const RACE = GOAL_RACE.date.getTime();
const START = GOAL_RACE.blockStart.getTime();

/** Local noon, `days` calendar days into the block: clear of midnight and of any clock change. */
const noonOfBlockDay = (days: number) => {
  const d = new Date(GOAL_RACE.blockStart);
  d.setDate(d.getDate() + days);
  d.setHours(12, 0, 0, 0);
  return d.getTime();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('GOAL_RACE', () => {
  it('starts the block on a Sunday, the plan-week anchor', () => {
    expect(GOAL_RACE.blockStart.getDay()).toBe(0);
  });

  it('has a totalWeeks that matches the calendar from block start to race day', () => {
    const utcDay = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    const days = (utcDay(GOAL_RACE.date) - utcDay(GOAL_RACE.blockStart)) / DAY;
    expect(days).toBe(GOAL_RACE.totalWeeks * 7);
  });

  it('names the race with a key both languages have', () => {
    expect(en.dashboard[GOAL_RACE.nameKey]).toBeTruthy();
    expect(he.dashboard[GOAL_RACE.nameKey]).toBeTruthy();
  });
});

describe('goalRaceProgress: days', () => {
  it('changes exactly on the 24-hour mark', () => {
    expect(goalRaceProgress(RACE - 2 * DAY).days).toBe(2);
    expect(goalRaceProgress(RACE - 2 * DAY + 1).days).toBe(1);
    expect(goalRaceProgress(RACE - DAY).days).toBe(1);
    expect(goalRaceProgress(RACE - DAY + 1).days).toBe(0);
  });

  it('is 0, never negative, around and long after the start', () => {
    for (const now of [RACE - 1, RACE, RACE + 1, RACE + 365 * DAY]) {
      expect(goalRaceProgress(now).days).toBe(0);
    }
  });

  it('keeps counting before the block starts', () => {
    expect(goalRaceProgress(RACE - 200 * DAY)).toEqual({ days: 200, week: 0, totalWeeks: GOAL_RACE.totalWeeks });
  });
});

describe('goalRaceProgress: week', () => {
  it('turns from pre-season to week 1 at the block start, to the millisecond', () => {
    expect(goalRaceProgress(START - 1).week).toBe(0);
    expect(goalRaceProgress(START).week).toBe(1);
    expect(goalRaceProgress(START + WEEK - 1).week).toBe(1);
    expect(goalRaceProgress(START + WEEK).week).toBe(2);
  });

  it('stays 0, never negative, long before the block', () => {
    expect(goalRaceProgress(START - 52 * WEEK).week).toBe(0);
  });

  it('gives every calendar day of the block its Sunday-to-Saturday week', () => {
    for (let day = 0; day < GOAL_RACE.totalWeeks * 7; day++) {
      expect(goalRaceProgress(noonOfBlockDay(day)).week, `block day ${day}`).toBe(Math.floor(day / 7) + 1);
    }
  });

  it('stays on the last week on race day, not one past it', () => {
    expect(goalRaceProgress(RACE)).toEqual({ days: 0, week: GOAL_RACE.totalWeeks, totalWeeks: GOAL_RACE.totalWeeks });
  });
});

describe('goalRaceProgress: the clock', () => {
  it('reads the current time when no instant is given', () => {
    vi.useFakeTimers();
    vi.setSystemTime(RACE - 10.5 * DAY);
    expect(goalRaceProgress()).toEqual(goalRaceProgress(RACE - 10.5 * DAY));
    expect(goalRaceProgress().days).toBe(10);

    vi.setSystemTime(RACE - 9.5 * DAY);
    expect(goalRaceProgress().days).toBe(9);
  });

  it('treats 0 as an instant, not as "use now"', () => {
    vi.useFakeTimers();
    vi.setSystemTime(RACE);
    const atEpoch = goalRaceProgress(0);
    expect(atEpoch.week).toBe(0);
    expect(atEpoch.days).toBe(Math.floor(RACE / DAY));
  });
});
