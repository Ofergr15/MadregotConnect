import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';

/** The coach's home: next week is planned when the trainee was given it. A draft nobody sent, or a week taken back, leaves them with no plan. */
const NOW = new Date('2026-12-26T19:00:00Z'); // Saturday 21:00 in Israel, after the hour
const NEXT = '2026-12-27';
let db: ReturnType<typeof createMemoryDb>;
let down = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t) => t === down) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsByTrainee: async (_s: unknown, ids: string[]) => new Map(ids.map((i) => [i, ['dan']])) }));
vi.mock('@/lib/academy/last-words-server', () => ({ readLastWords: async () => new Map() }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));
const { readHub } = await import('@/lib/academy/hub-server');

beforeEach(() => {
  down = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'is_academy', 'approved', 'status', 'role', 'extra_roles', 'availability', 'academy_pause_reason', 'academy_capacity', 'garmin_auth', 'created_at'],
    weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'publish_at', 'source', 'body'],
    workout_deliveries: ['id', 'plan_id', 'athlete_id', 'status', 'workout_date'], activity_plan_matches: ['weekly_plan_id', 'workout_key'],
  } });
  db.tables.athletes.push({ id: 'noa', name: 'Noa', is_academy: true, approved: true, status: 'active', role: 'runner', extra_roles: [], created_at: '2026-06-01T00:00:00Z' });
});
const week = (status: string) => db.tables.weekly_plans.push({ id: 'w', athlete_id: 'noa', week_start_date: NEXT, status, created_at: '2026-12-25T08:00:00Z', parsed_workouts: { workouts: [{ dayOfWeek: 0, name: 'קל' }] } });
const version = (state: string) => db.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'w', state, week_start: NEXT, athlete_id: 'noa', published_at: '2026-12-25T08:00:00Z', source: null });
const coach = async () => { const t = (await readHub({ view: 'coach', views: ['coach'], callerId: 'dan', scope: null, now: NOW })).trainees[0]; return [t.hasNextPlan, t.plan]; };
const own = async () => (await readHub({ view: 'trainee', views: ['trainee'], callerId: 'noa', scope: null, now: NOW })).me!.nextWeekReady;

describe('next week on the academy home', () => {
  it('sent: ready', async () => { week('pushed'); expect(await coach()).toEqual([true, 'ready']); expect(await own()).toBe(true); });
  it('no week: late', async () => { expect(await coach()).toEqual([false, 'late']); });
  it('a draft nobody sent: late, and the trainee is not told that it is ready', async () => { week('draft'); expect(await coach()).toEqual([false, 'late']); expect(await own()).toBe(false); });
  it('taken back: the same', async () => { week('draft'); version('unpublished'); expect(await coach()).toEqual([false, 'late']); expect(await own()).toBe(false); });
  it('sent and edited since: ready', async () => { week('draft'); version('published'); expect(await coach()).toEqual([true, 'ready']); });
  it('whether it was sent, not read: nobody is called late', async () => { week('draft'); version('unpublished'); down = 'weekly_plan_versions'; expect(await coach()).toEqual([true, 'ready']); });
});
