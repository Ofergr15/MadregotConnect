import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

vi.mock('@/lib/plans/scope-server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/plans/scope-server')>('@/lib/plans/scope-server');
  return { ...actual, ownPlanRowsCount: async () => true, youthPlanReader: async () => false };
});

import { COACH_ID } from '@/lib/constants';
import { evaluateFeedbackPrompt, plannedKindForDate, promptHistory } from '@/lib/feedback/prompts-server';

const ATHLETE = '11111111-1111-4111-8111-111111111111';
const WEEK = '2026-12-13'; // a Sunday: the plan week
const WED = '2026-12-16'; // dayOfWeek 3
const NOW = new Date('2026-12-16T12:00:00Z'); // 14:00 in Israel

const PROMPT_COLS = [
  'id', 'created_at', 'athlete_id', 'activity_id', 'planned_kind', 'mode', 'pushed', 'pushed_on', 'held',
  'answered_at', 'dismissed_at',
];

function makeDb(opts: { workouts?: unknown[]; week?: { start: string; saved: unknown }; availability?: string; noPromptTable?: boolean } = {}) {
  const schema: Record<string, string[]> = {
    athletes: ['id', 'availability', 'is_academy'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
  };
  if (!opts.noPromptTable) schema.feedback_prompts = PROMPT_COLS;
  const db = createMemoryDb({ schema });
  db.tables['athletes'].push(...([{ id: ATHLETE, availability: opts.availability ?? 'active', is_academy: true }]));
  if (opts.workouts || opts.week) {
    db.tables['weekly_plans'].push(...([{
      id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: opts.week?.start ?? WEEK, status: 'pushed',
      parsed_workouts: opts.week?.saved ?? { workouts: opts.workouts }, created_at: '2026-12-10T00:00:00Z',
    }]));
  }
  return db;
}

const qualityDay = (dayOfWeek: number) => ({
  dayOfWeek, workoutName: 'אינטרוולים',
  steps: [{ type: 'interval', durationType: 'distance', durationValue: 1000 }],
});

describe('plannedKindForDate', () => {
  it('is null when no plan row exists for that week', async () => {
    const db = makeDb();
    expect(await plannedKindForDate(db.client as never, WED, ATHLETE)).toBeNull();
  });

  it('is null when the plan has nothing on that weekday', async () => {
    const db = makeDb({ workouts: [qualityDay(1)] });
    expect(await plannedKindForDate(db.client as never, WED, ATHLETE)).toBeNull();
  });

  it('reads an interval day as quality', async () => {
    const db = makeDb({ workouts: [qualityDay(3)] });
    expect(await plannedKindForDate(db.client as never, WED, ATHLETE)).toBe('quality');
  });
});

// Two of the club's weeks as they are stored (fixtures/plan-verify): the three packs' lists under one object.
// This reader took the object for a list, so every run was an unplanned one.
describe('a week as it is really saved', () => {
  const saved = (start: string) => JSON.parse(readFileSync(`src/__tests__/fixtures/plan-verify/${start}.plan.json`, 'utf8'));
  const DAYS = [
    ['2026-09-06', '2026-09-07', 'easy'], // Monday, 12 km easy
    ['2026-09-06', '2026-09-08', 'quality'], // Tuesday, intervals
    ['2026-09-06', '2026-09-09', 'long'], // Wednesday, 13 to 17 km: a planned range goes by its upper end, and 16 is long
    ['2026-10-11', '2026-10-13', 'quality'],
    ['2026-10-11', '2026-10-14', 'long'], // Wednesday, over 16 km without the optional evening
  ] as const;

  it.each(DAYS)('week %s, %s: %s, by pack and as one list', async (start, date, kind) => {
    const packs = saved(start);
    expect(Object.keys(packs)).toEqual(['group1', 'group2', 'group3']);
    for (const week of [packs, packs.group1]) {
      const db = makeDb({ week: { start, saved: week } });
      expect(await plannedKindForDate(db.client as never, date, ATHLETE)).toBe(kind);
    }
  });

  it('a run on a quality day is recorded as quality, not as unplanned', async () => {
    const db = makeDb({ week: { start: '2026-09-06', saved: saved('2026-09-06') } });
    const decision = await evaluateFeedbackPrompt(db.client as never, {
      athleteId: ATHLETE, activityId: 'act-1', dateStr: '2026-09-08', distanceKm: 20, now: new Date('2026-09-08T12:00:00Z'),
    });
    expect(decision).toMatchObject({ mode: 'card', reason: 'quality' });
    expect(db.tables.feedback_prompts[0]).toMatchObject({ planned_kind: 'quality' });
  });
});

describe('promptHistory', () => {
  it('maps rows newest first and coerces nulls and booleans', async () => {
    const db = makeDb();
    db.tables['feedback_prompts'].push(...([
      { id: 1, created_at: '2026-12-10T10:00:00Z', athlete_id: ATHLETE, mode: 'card', planned_kind: 'quality', pushed: true, pushed_on: '2026-12-10' },
      { id: 2, created_at: '2026-12-12T10:00:00Z', athlete_id: ATHLETE, mode: 'none', pushed: null },
      { id: 3, created_at: '2026-12-12T11:00:00Z', athlete_id: 'someone-else', mode: 'card', pushed: true },
    ]));
    const rows = await promptHistory(db.client as never, ATHLETE);
    expect(rows.map((r) => r.createdAt)).toEqual(['2026-12-12T10:00:00Z', '2026-12-10T10:00:00Z']);
    expect(rows[0]).toMatchObject({ plannedKind: null, pushed: false, pushedOn: null, answeredAt: null, dismissedAt: null });
    expect(rows[1]).toMatchObject({ mode: 'card', plannedKind: 'quality', pushed: true, pushedOn: '2026-12-10' });
  });

  it('is empty when the table is missing (migration not pasted)', async () => {
    const db = makeDb({ noPromptTable: true });
    expect(await promptHistory(db.client as never, ATHLETE)).toEqual([]);
  });
});

describe('evaluateFeedbackPrompt', () => {
  let run: { athleteId: string; activityId: string; dateStr: string; distanceKm: number; now: Date };
  beforeEach(() => {
    run = { athleteId: ATHLETE, activityId: 'act-1', dateStr: WED, distanceKm: 10, now: NOW };
  });

  it('pushes after a quality session and records the decision', async () => {
    const db = makeDb({ workouts: [qualityDay(3)] });
    const decision = await evaluateFeedbackPrompt(db.client as never, run);
    expect(decision).toMatchObject({ mode: 'card', push: true, reason: 'quality' });
    const rows = db.tables.feedback_prompts;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      athlete_id: ATHLETE, activity_id: 'act-1', planned_kind: 'quality', mode: 'card', pushed: true, pushed_on: WED,
    });
  });

  it('evaluates a run once: the second call returns null and writes nothing', async () => {
    const db = makeDb({ workouts: [qualityDay(3)] });
    await evaluateFeedbackPrompt(db.client as never, run);
    expect(await evaluateFeedbackPrompt(db.client as never, run)).toBeNull();
    expect(db.tables.feedback_prompts).toHaveLength(1);
  });

  it('holds the push on the daily cap but still records the card', async () => {
    const db = makeDb({ workouts: [qualityDay(3)] });
    await evaluateFeedbackPrompt(db.client as never, run);
    const second = await evaluateFeedbackPrompt(db.client as never, { ...run, activityId: 'act-2' });
    expect(second).toMatchObject({ mode: 'card', push: false, held: 'daily_cap' });
    expect(db.tables.feedback_prompts.find((r) => r.activity_id === 'act-2')).toMatchObject({ pushed: false, pushed_on: null, held: 'daily_cap' });
  });

  it('asks nobody who is injured or paused', async () => {
    const db = makeDb({ workouts: [qualityDay(3)], availability: 'injured' });
    expect(await evaluateFeedbackPrompt(db.client as never, run)).toMatchObject({ mode: 'none', push: false, reason: 'unavailable' });
  });

  it('records an unplanned day as mode none with a null kind', async () => {
    const db = makeDb();
    expect(await evaluateFeedbackPrompt(db.client as never, run)).toMatchObject({ mode: 'none', reason: 'unplanned' });
    expect(db.tables.feedback_prompts[0]).toMatchObject({ planned_kind: null, mode: 'none' });
  });

  it('returns null when the table is missing', async () => {
    const db = makeDb({ noPromptTable: true, workouts: [qualityDay(3)] });
    expect(await evaluateFeedbackPrompt(db.client as never, run)).toBeNull();
  });
});
