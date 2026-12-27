import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/**
 * R132-03. The morning's push to the staff: "N finished" counted every activity, so a ride, a walk and a second run each
 * made one more, and the push could go out before most of the runners were in.
 */
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
const { qualityPush, qualityPushReady } = await import('@/lib/quality-session/server');

const DAY = '2026-12-29', LAST_WEEK = '2026-12-22', HALF_PAST_8 = 8 * 60 + 30;
let db: ReturnType<typeof createMemoryDb>;
let n = 0;
const did = (athlete_id: string, activity_type: string | null = 'running', day = DAY, distance = 9000) =>
  db.tables.athlete_activities.push({ id: `r${++n}`, athlete_id, activity_type, start_time: `${day}T06:00:00`, distance });
const body = async () => (await qualityPush(db.client as never, DAY))!.copy('he').body;
const ready = () => qualityPushReady(db.client as never, DAY, HALF_PAST_8);

beforeEach(() => {
  db = createMemoryDb({ schema: {
    athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance'],
    workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts', 'status'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
  db.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-27', created_at: '2026-12-24T10:00:00Z', status: 'pushed',
    parsed_workouts: { workouts: [{ dayOfWeek: 2, name: 'אינטרוולים 6×1000', steps: [] }] } });
});

describe('the quality morning push', () => {
  it('counts people who ran, once each', async () => {
    did('a'); did('a', 'track_running'); did('b', null); did('c', 'trail_running');
    did('d', 'cycling'); did('e', 'walking'); did('f', 'running', DAY, 400);
    expect(await body()).toContain('3');
  });
  it('rides and walks do not make it "most of them"', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) did(id, 'running', LAST_WEEK);
    did('a'); did('b'); did('x', 'cycling'); did('y', 'walking');
    expect(await ready()).toBe(false);
    did('c'); did('d');
    expect(await ready()).toBe(true);
  });
  it('last week\'s rides do not hold it back', async () => {
    for (const id of ['a', 'b', 'c']) { did(id, 'running', LAST_WEEK); did(id); }
    for (const id of ['r1', 'r2', 'r3', 'r4']) did(id, 'cycling', LAST_WEEK);
    expect(await ready()).toBe(true);
  });
});
