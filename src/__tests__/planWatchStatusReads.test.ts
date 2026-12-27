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
const { EARLIER_ACCOUNT } = await import('@/lib/garmin/earlier-account');
const WEEK = '2026-11-22';

beforeEach(() => {
  broken = '';
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'athlete_id', 'parsed_workouts', 'status', 'week_start_date'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_key', 'workout_date', 'status', 'garmin_workout_id', 'provider', 'device_confirmed_at', 'superseded_at', 'error_message', 'created_at'],
      athletes: ['id', 'name', 'garmin_auth', 'group_id', 'coach_id', 'status', 'email', 'approved', 'role', 'extra_roles', 'is_super_user', 'is_academy'],
      groups: ['id', 'name', 'pace_profile', 'coach_id', 'created_at'],
      app_settings: ['key', 'value'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      athlete_devices: ['id', 'athlete_id', 'revoked_at', 'scheduler_authorized', 'platform'],
    },
    maxRows: 1000,
    fail: (q) => (q.op === 'select' && q.table === broken ? TIMEOUT : null),
  });
  db.tables.weekly_plans.push({ id: 'p', athlete_id: null, status: 'pushed', week_start_date: WEEK, parsed_workouts: {} });
  for (let i = 0; i < 300; i++) {
    const id = `r${String(i).padStart(3, '0')}`;
    db.tables.athletes.push({ id, name: id, garmin_auth: { t: 1 }, group_id: null, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete' });
    for (let d = 0; d < 5; d++) db.tables.workout_deliveries.push({ id: `${id}-${d}`, plan_id: 'p', athlete_id: id, workout_date: `2026-11-${22 + d}`, status: 'success', created_at: '2026-11-21T10:00:00Z' });
  }
  db.tables.athletes.push({ id: 'w', name: 'w', garmin_auth: null, group_id: null, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete' });
});

describe('planWatchStatus', () => {
  it('every runner of a week with more than 1,000 rows, each with every session', async () => {
    const s = await planWatchStatus('p', WEEK);
    expect(s.runners).toHaveLength(300);
    expect(s.runners.every((r) => r.state === 'ok' && r.ok === 5)).toBe(true);
    expect(s.noWatch.map((r) => r.athleteId)).toEqual(['w']);
  });

  it('delivered: a session that arrived, not one that failed or is on its way; given: a published week, and a draft not read is not known', async () => {
    expect(await planWatchStatus('p', WEEK)).toMatchObject({ delivered: true, given: true });
    db.tables.workout_deliveries.forEach((r, i) => { r.status = i % 2 ? 'failed' : 'pending'; });
    expect(await planWatchStatus('p', WEEK)).toMatchObject({ delivered: false, given: true });
    db.tables.weekly_plans[0].status = 'draft'; // no versions table here: not read
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await planWatchStatus('p', WEEK)).given).toBeNull();
  });

  it.each(['weekly_plans', 'workout_deliveries', 'athletes', 'athlete_devices'])('%s not read: an error, never "did not get it"', async (table) => {
    broken = table;
    await expect(planWatchStatus('p', WEEK)).rejects.toBeTruthy();
  });

  it.each([[true, ['ok', 'ok', 'failed', 'ok', 'ok', 'none', 'none'], 'failed', EARLIER_ACCOUNT], [false, ['ok', 'ok', 'none', 'ok', 'ok', 'none', 'none'], 'ok', null]] as const)(
    'a day that is only on an earlier Garmin account, garmin_account_change on: %s', async (on, days, state, error) => {
      const day = (d: number) => ({ dayOfWeek: d, name: 'x', workoutKey: `day-${d}-part-1-single`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] });
      db.tables.weekly_plans[0].parsed_workouts = { workouts: [0, 1, 2, 3, 4].map(day) };
      const mine = db.tables.workout_deliveries.filter((r) => r.athlete_id === 'r000');
      mine.forEach((r, d) => { r.workout_key = `day-${d}-part-1-single`; });
      Object.assign(mine[2], { status: 'failed', error_message: EARLIER_ACCOUNT });
      if (on) db.tables.feature_enablements.push({ feature: 'garmin_account_change', scope_type: 'club', scope_id: '*', enabled: true });
      const { runners } = await planWatchStatus('p', WEEK);
      expect(runners.find((r) => r.athleteId === 'r000')).toMatchObject({ days, state, error });
      expect(runners.filter((r) => r.state !== 'ok')).toHaveLength(on ? 1 : 0);
    });
});
