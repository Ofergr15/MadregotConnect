import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/**
 * S62. A trainee's own week is a weekly_plans row under the club's coach id too. The club's quality day (whether
 * the staff are asked, and what the pushes of the day before say) was read from the newest row of the week, so a
 * trainee's week saved after the club's decided it for everybody.
 */
const WEEK = '2026-12-27', TUESDAY = '2026-12-29', WEDNESDAY = '2026-12-30';
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: { athleteId: 'staff', isStaff: true, isSuperUser: true, role: 'admin', roles: ['admin'] } }),
}));
const { loadQualityWorkout } = await import('@/lib/quality-session/server');
const { GET } = await import('@/app/api/quality-session/plan-days/route');

const reps = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, description: '', steps: [
  { order: 1, type: 'repeat', repeatCount: 6, repeatSteps: [
    { order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPace: '3:40' },
    { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
  ] },
] });
const week = (athlete_id: string | null, created_at: string, workouts: unknown[]) => db.tables.weekly_plans.push({
  id: `${athlete_id ?? 'club'}`, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, created_at, parsed_workouts: { workouts },
});
const days = async () => (await (await GET(new Request(`http://x/api/quality-session/plan-days?week=${WEEK}`))).json()).days;

beforeEach(() => {
  db = createMemoryDb({ schema: {
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
});

describe('a trainee\'s week saved after the club\'s', () => {
  it('does not make its day a club quality day, nor take the club\'s away', async () => {
    week(null, '2026-12-24T10:00:00Z', [reps(2, 'club intervals')]);
    week('trainee', '2026-12-26T10:00:00Z', [reps(3, 'trainee intervals')]);
    expect(await loadQualityWorkout(db.client, TUESDAY)).toMatchObject({ name: 'club intervals' });
    expect(await loadQualityWorkout(db.client, WEDNESDAY)).toBeNull();
    expect(await days(), 'the screen where staff pick the days').toEqual([2]);
  });
  it('with no club week yet, there is no club quality day', async () => {
    week('trainee', '2026-12-26T10:00:00Z', [reps(3, 'trainee intervals')]);
    expect(await loadQualityWorkout(db.client, WEDNESDAY)).toBeNull();
    expect(await days()).toEqual([]);
  });
  it('the newest of the club\'s own rows still counts', async () => {
    week(null, '2026-12-24T10:00:00Z', [reps(2, 'first')]);
    week(null, '2026-12-25T10:00:00Z', [reps(2, 'second')]);
    expect(await loadQualityWorkout(db.client, TUESDAY)).toMatchObject({ name: 'second' });
  });
});
