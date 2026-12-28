import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { loadThresholdSources } from '@/lib/academy/book-server';
import { loadNotes, loadTestBasis, weekCounts } from '@/lib/academy/coach-tools-server';
import { loadTestsFor } from '@/lib/academy/load-server';
import { receiptCounts } from '@/lib/academy/week-moments-server';

/**
 * R54-04: the database answers at most 1,000 rows and says nothing of the rest. These reads take all of them: a trainee
 * whose only test is an old one kept no paces, and the load was computed on a test that is not the newest.
 */
let mem: ReturnType<typeof createMemoryDb>;

const id = (n: number) => `r${String(n).padStart(6, '0')}`;
const test = (n: number, athlete_id: string, test_date: string, distance_m = 6000) => ({
  id: id(n), athlete_id, test_date, protocol: '30min', duration_sec: 1800, distance_m, excluded_reason: null, status: 'approved',
});

beforeEach(() => {
  mem = createMemoryDb({ maxRows: 1000, schema: {
    academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'comment', 'pain', 'pain_detail', 'created_at'],
    workout_feedback_messages: ['id', 'sender_athlete_id', 'body', 'created_at'],
    academy_week_moment_receipts: ['moment_id', 'athlete_id', 'delivered_at', 'read_at'],
  } });
});

describe('more than a thousand tests', () => {
  beforeEach(() => {
    // The one old test of `old`, 1,100 newer ones of `busy`, and the newest of all, also of `busy`: a faster one.
    mem.tables.academy_tests.push(test(0, 'old', '2024-01-01'));
    for (let i = 1; i <= 1100; i++) mem.tables.academy_tests.push(test(i, 'busy', '2025-06-01'));
    mem.tables.academy_tests.push(test(2000, 'busy', '2026-12-01', 7200));
  });

  it('the trainee with only an old test keeps their pace', async () => {
    expect((await loadThresholdSources(mem.client as never, ['old', 'busy'])).old?.sec).toBe(300);
    expect((await loadTestBasis(mem.client as never, ['old', 'busy'])).old).toMatchObject({ thresholdSec: 300, testDate: '2024-01-01' });
  });
  it('the load stands on the newest test', async () => {
    expect((await loadTestsFor(mem.client as never, ['old', 'busy'])).busy.at(-1)).toMatchObject({ date: '2026-12-01' });
  });
});

it('notes, weeks and receipts past the first thousand are counted', async () => {
  for (let i = 0; i < 1001; i++) {
    const created_at = '2026-12-20T10:00:00Z';
    mem.tables.workout_feedback.push({ id: id(i), athlete_id: i === 1000 ? 'last' : 'a', garmin_activity_id: 5, comment: 'x', pain: false, pain_detail: null, created_at });
    mem.tables.workout_feedback_messages.push({ id: id(i), sender_athlete_id: i === 1000 ? 'last' : 'a', body: 'y', created_at });
    mem.tables.academy_week_moment_receipts.push({ moment_id: 'm', athlete_id: id(i), delivered_at: created_at, read_at: created_at });
    mem.tables.weekly_plans.push({
      id: id(i), coach_id: COACH_ID, athlete_id: i === 1000 ? 'last' : id(i), week_start_date: '2026-12-20', status: 'pushed',
      created_at: i === 1000 ? '2026-12-01T00:00:00Z' : created_at, parsed_workouts: { workouts: [{ dayOfWeek: 1, name: 'קל', steps: [{ type: 'active', durationType: 'distance', durationValue: 5000 }] }] },
    });
  }
  expect((await loadNotes(mem.client as never, ['a', 'last'], '2026-12-13T00:00:00Z')).last).toHaveLength(2);
  expect((await receiptCounts(mem.client as never, ['m'])).get('m')).toEqual({ delivered: 1001, read: 1001 });
  expect((await weekCounts(mem.client as never, [...Array.from({ length: 1000 }, (_, i) => id(i)), 'last'], ['2026-12-20'])).last).toEqual({ '2026-12-20': 1 });
});
