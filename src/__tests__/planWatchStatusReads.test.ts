import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Who got the week on the watch (lib/plans/watch-status). A failed read, or one cut at 1,000 rows, said that runners had
 * not received it, with their names, and invited the coach to send to the club again. Synthetic people only.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let db: ReturnType<typeof createMemoryDb>;
let broken = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { COACH_ID } = await import('@/lib/constants');
const WEEK = '2026-11-22';

beforeEach(() => {
  broken = '';
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'parsed_workouts'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'status', 'garmin_workout_id', 'provider', 'device_confirmed_at', 'superseded_at', 'error_message', 'created_at'],
      athletes: ['id', 'name', 'garmin_auth', 'group_id', 'coach_id', 'status'],
      groups: ['id', 'name', 'pace_profile', 'coach_id', 'created_at'],
      app_settings: ['key', 'value'],
      athlete_devices: ['id', 'athlete_id', 'revoked_at', 'scheduler_authorized', 'platform'],
    },
    maxRows: 1000,
    fail: (q) => (q.op === 'select' && q.table === broken ? TIMEOUT : null),
  });
  db.tables.weekly_plans.push({ id: 'p', parsed_workouts: {} });
  for (let i = 0; i < 300; i++) {
    const id = `r${String(i).padStart(3, '0')}`;
    db.tables.athletes.push({ id, name: id, garmin_auth: { t: 1 }, group_id: null, coach_id: COACH_ID, status: 'active' });
    for (let d = 0; d < 5; d++) db.tables.workout_deliveries.push({ id: `${id}-${d}`, plan_id: 'p', athlete_id: id, workout_date: `2026-11-${22 + d}`, status: 'success', created_at: '2026-11-21T10:00:00Z' });
  }
  db.tables.athletes.push({ id: 'w', name: 'w', garmin_auth: null, group_id: null, coach_id: COACH_ID, status: 'active' });
});

describe('planWatchStatus', () => {
  it('every runner of a week with more than 1,000 rows, each with every session', async () => {
    const s = await planWatchStatus('p', WEEK);
    expect(s.runners).toHaveLength(300);
    expect(s.runners.every((r) => r.state === 'ok' && r.ok === 5)).toBe(true);
    expect(s.noWatch.map((r) => r.athleteId)).toEqual(['w']);
  });

  it.each(['weekly_plans', 'workout_deliveries', 'athletes', 'athlete_devices'])('%s not read: an error, never "did not get it"', async (table) => {
    broken = table;
    await expect(planWatchStatus('p', WEEK)).rejects.toBeTruthy();
  });
});
