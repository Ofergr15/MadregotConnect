import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import { packSession } from '@/lib/ai/splitGroups';
import { boardCounts, boardStates, sessionBoardsPublished } from '@/lib/plans/publish-boards';
import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';

const w = (name: string, published = false): ParsedWorkout => ({
  dayOfWeek: 0,
  name,
  steps: [],
  ...(published ? { clipboardImageUrl: `https://cdn/${name}.png` } : {}),
});

const plan = (...flags: boolean[][]): GroupedWeeklyPlans => ({
  group1: { workouts: flags.map((f, i) => w(`s${i}`, f[0])) },
  group2: { workouts: flags.map((f, i) => w(`s${i}`, f[1])) },
  group3: { workouts: flags.map((f, i) => w(`s${i}`, f[2])) },
});

describe('boardStates', () => {
  it('lists three boards per session, session-major', () => {
    const boards = boardStates(plan([true, true, true], [true, false, false]));
    expect(boards).toHaveLength(6);
    expect(boards.map((b) => `${b.index}${b.group}`)).toEqual(['01', '02', '03', '11', '12', '13']);
    expect(boards.map((b) => b.published)).toEqual([true, true, true, true, false, false]);
  });

  it('counts a nine-session week as twenty-seven boards', () => {
    const nine = plan(...Array.from({ length: 9 }, () => [false, false, false]));
    expect(boardCounts(nine)).toEqual({ published: 0, total: 27 });
  });
});

describe('a pack without one of the sessions', () => {
  const day = (dayOfWeek: number, name: string, published = false) => ({ ...w(name, published), dayOfWeek });
  const p: GroupedWeeklyPlans = {
    group1: { workouts: [day(0, 'a', true), day(2, 'b', true), day(4, 'c', true)] },
    group2: { workouts: [day(0, 'a', true), day(4, 'c', true)] },
    group3: { workouts: [day(0, 'a', true), day(2, 'x'), day(2, 'y', true), day(4, 'c', true)] },
  };
  it('the session is found by itself, not by its place', () => {
    expect([0, 1, 2].map((i) => packSession(p, 2, i))).toEqual([0, -1, 1]);
    expect([0, 1, 2].map((i) => packSession(p, 3, i))).toEqual([0, -1, 3]); // two on that day, neither is surely it
  });
  it('has no board for it, and one that is not certain is not called published', () => {
    expect(boardStates(p).filter((b) => b.index === 1)).toEqual([{ group: 1, index: 1, published: true }, { group: 3, index: 1, published: false }]);
    expect(sessionBoardsPublished(p, 2)).toBe(3);
  });
  it('the studio changes, shows and edits a pack\'s session this way, and names who was left alone', () => {
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    expect(page).not.toMatch(/workouts\[(clipboardWorkoutIndex|workoutIndex|safeIndex)\](?!\?\.dayOfWeek)/);
    expect(page).toContain("t('refineWithout'");
    const say = (packs: string) => createTranslator({ locale: 'he', messages: he, namespace: 'planner' })('refineWithout', { packs });
    expect(say('2')).toContain('אצל דבוקה 2,');
    expect(say('both')).toContain('דבוקה 2 ואצל דבוקה 3');
  });
});

describe('boardCounts', () => {
  it('does not call a plan published because group ❶ is', () => {
    // What the old "published" badge said, on the tab that happened to be open.
    expect(boardCounts(plan([true, false, false]))).toEqual({ published: 1, total: 3 });
  });
});

describe('sessionBoardsPublished', () => {
  it('answers 0..3 for one session', () => {
    const p = plan([true, true, false], [false, false, false]);
    expect(sessionBoardsPublished(p, 0)).toBe(2);
    expect(sessionBoardsPublished(p, 1)).toBe(0);
  });

  it('is 0 for an index the plan does not have', () => {
    expect(sessionBoardsPublished(plan([true, true, true]), 7)).toBe(0);
  });
});
