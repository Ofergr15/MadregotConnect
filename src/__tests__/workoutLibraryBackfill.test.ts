import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { libraryRowsFromPlan, workoutFingerprint } from '@/lib/workouts/library';
import {
  chunk, collectBackfillRows, parseBackfillArgs, partitionNew, perPack, sampleLine,
  type BackfillPlan,
} from '@/lib/workouts/library-backfill';

/**
 * supabase/ops/workout-library-backfill.mts — the pure part: rows match the live path exactly
 * (same function, same fingerprint), one row per fingerprint across weeks, newest week wins,
 * existing fingerprints are skipped (a re-run inserts 0), and args default to a dry run.
 */

const intervals: ParsedWorkout = {
  dayOfWeek: 2,
  name: 'יום שלישי',
  workoutName: '6 × 1 ק״מ',
  workoutKey: 'tue-1',
  clipboardImageUrl: 'https://x/img.png',
  steps: [
    { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
    {
      order: 2, type: 'interval', durationType: 'distance', durationValue: 6000, targetType: 'no_target', repeatCount: 6,
      repeatSteps: [
        { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 210, targetPaceMaxPerKm: 220 },
        { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
      ],
    },
    { order: 3, type: 'cooldown', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
  ],
} as ParsedWorkout;
const easy: ParsedWorkout = {
  dayOfWeek: 4,
  name: 'יום חמישי',
  workoutName: 'קל 8',
  steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }],
} as ParsedWorkout;
const restDay = { dayOfWeek: 6, name: 'מנוחה', steps: [] } as unknown as ParsedWorkout;

const grouped = (g1: ParsedWorkout[], g2: ParsedWorkout[] = []) => ({ group1: { workouts: g1 }, group2: { workouts: g2 } });
const plan = (id: string, parsed: unknown, created_at: string | null, athlete_id: string | null = null): BackfillPlan => ({ id, parsed_workouts: parsed, created_at, athlete_id });

describe('collectBackfillRows', () => {
  it('builds the same row the live path writes for one week (plus first_seen_at)', () => {
    const parsed = grouped([intervals, restDay]);
    const at = '2026-03-02T08:00:00.000Z';
    const live = libraryRowsFromPlan(parsed, 'p1', at);
    const { rows, plansScanned, workoutsFound } = collectBackfillRows([plan('p1', parsed, at)]);
    expect(plansScanned).toBe(1);
    expect(workoutsFound).toBe(1); // the rest day is not a workout
    expect(rows).toEqual(live.map((r) => ({ ...r, first_seen_at: at })));
    expect(rows[0].fingerprint).toBe(workoutFingerprint(intervals, 1));
    expect(rows[0].workout).not.toHaveProperty('clipboardImageUrl');
  });

  it('one row per (pack, workout) across weeks: newest week wins, oldest gives first_seen_at, order-free', () => {
    const plans = [
      plan('p-new', grouped([{ ...intervals, dayOfWeek: 3 }]), '2026-05-01T00:00:00Z'),
      plan('p-old', grouped([intervals]), '2026-03-01T00:00:00Z'),
      plan('p-mid', grouped([intervals]), '2026-04-01T00:00:00Z'),
    ];
    for (const order of [plans, [...plans].reverse()]) {
      const { rows, workoutsFound } = collectBackfillRows(order);
      expect(workoutsFound).toBe(3);
      expect(rows).toHaveLength(1);
      expect(rows[0].source_plan_id).toBe('p-new');
      expect(rows[0].last_seen_at).toBe('2026-05-01T00:00:00.000Z');
      expect(rows[0].first_seen_at).toBe('2026-03-01T00:00:00.000Z');
    }
  });

  it('the same workout in two packs, or in a flat week, is a different row (pack is in the key)', () => {
    const { rows } = collectBackfillRows([
      plan('a', grouped([intervals], [intervals]), '2026-03-01T00:00:00Z'),
      plan('b', { workouts: [intervals] }, '2026-03-02T00:00:00Z'),
    ]);
    expect(rows.map((r) => r.group_number).sort()).toEqual([1, 2, null]);
    expect(new Set(rows.map((r) => r.fingerprint)).size).toBe(3);
  });

  it("a trainee's week: structure only, no words, paces or plan; also when athlete_id was not read", () => {
    const own = { workouts: [{ ...intervals, name: 'דנה', description: 'ברך' }] };
    const unread = { id: 'b', parsed_workouts: own, created_at: '2026-03-02T00:00:00Z' } as unknown as BackfillPlan;
    for (const p of [plan('a', own, '2026-03-01T00:00:00Z', 'trainee-1'), unread]) {
      const { rows } = collectBackfillRows([p]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ source_plan_id: null, group_number: null });
      expect(JSON.stringify(rows[0])).not.toMatch(/דנה|ברך|targetPace|trainee-1/);
    }
  });

  it('the backfill script reads who the week is for', () => {
    expect(readFileSync('supabase/ops/workout-library-backfill.mts', 'utf8')).toMatch(/select\('id, parsed_workouts, created_at, athlete_id'\)/);
  });

  it('accumulates across pages into one map (the script reads in batches)', () => {
    const m = new Map();
    collectBackfillRows([plan('a', grouped([intervals]), '2026-03-01T00:00:00Z')], m);
    const second = collectBackfillRows([plan('b', grouped([intervals, easy]), '2026-03-08T00:00:00Z')], m);
    expect(second.rows).toHaveLength(2);
    expect(second.rows.find((r) => r.name === '6 × 1 ק״מ')?.source_plan_id).toBe('b');
  });

  it('a week with no or a bad created_at never looks newest; junk parsed_workouts yields nothing', () => {
    const { rows } = collectBackfillRows([
      plan('dated', grouped([intervals]), '2026-03-01T00:00:00Z'),
      plan('undated', grouped([intervals]), null),
      plan('bad', grouped([intervals]), 'not a date'),
      plan('junk', 'nope', '2026-06-01T00:00:00Z'),
      plan('empty', {}, '2026-06-01T00:00:00Z'),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].source_plan_id).toBe('dated');
    expect(rows[0].first_seen_at).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('partitionNew + perPack', () => {
  const { rows } = collectBackfillRows([plan('a', grouped([intervals, easy], [easy]), '2026-03-01T00:00:00Z'), plan('b', { workouts: [easy] }, '2026-03-02T00:00:00Z')]);

  it('first run inserts all; a re-run (table holds every fingerprint) inserts 0', () => {
    expect(partitionNew(rows, new Set()).toInsert).toHaveLength(4);
    const again = partitionNew(rows, new Set(rows.map((r) => r.fingerprint)));
    expect(again.toInsert).toHaveLength(0);
    expect(again.present).toHaveLength(4);
  });

  it('a row the live path already wrote is skipped, never rewritten', () => {
    const live = rows.find((r) => r.group_number === 1 && r.name === 'קל 8')!;
    const { toInsert, present } = partitionNew(rows, new Set([live.fingerprint]));
    expect(present).toEqual([live]);
    expect(toInsert).toHaveLength(3);
    expect(perPack(toInsert, present)).toEqual([
      { pack: 'pack 1', insert: 1, present: 1 },
      { pack: 'pack 2', insert: 1, present: 0 },
      { pack: 'no pack (flat week)', insert: 1, present: 0 },
    ]);
  });

  it('sampleLine prints pack, type, distance and name', () => {
    const line = sampleLine(rows.find((r) => r.name === '6 × 1 ק״מ')!);
    expect(line).toContain('pack 1');
    expect(line).toContain('intervals');
    expect(line).toContain('km');
    expect(line).toContain('6 × 1 ק״מ');
  });
});

describe('chunk', () => {
  it('splits into batches and rejects a zero size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
    expect(() => chunk([1], 0)).toThrow();
  });
});

describe('parseBackfillArgs', () => {
  it('defaults to a dry run; only --apply writes', () => {
    expect(parseBackfillArgs([])).toEqual({ apply: false, readBatch: 500, writeBatch: 200, sample: 10 });
    expect(parseBackfillArgs(['--apply']).apply).toBe(true);
    expect(parseBackfillArgs(['--dry-run']).apply).toBe(false);
    expect(parseBackfillArgs(['--read-batch=50', '--write-batch=25', '--sample=0'])).toMatchObject({ readBatch: 50, writeBatch: 25, sample: 0 });
  });

  it('a typo or bad value is an error, never a silent write', () => {
    expect(() => parseBackfillArgs(['--aply'])).toThrow(/unknown/);
    expect(() => parseBackfillArgs(['--apply=yes'])).toThrow(/unknown/);
    expect(() => parseBackfillArgs(['--apply', '--dry-run'])).toThrow();
    expect(() => parseBackfillArgs(['--write-batch=0'])).toThrow();
    expect(() => parseBackfillArgs(['--read-batch=abc'])).toThrow();
  });
});
