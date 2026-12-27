import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/** Item 149: Tuesday's workout done on Wednesday, a rest day. Done everywhere, but missed in the pack's percentages. */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] } }),
  mayActFor: () => true,
}));

const PACK = uid(), RUN = uid(), RUNNERS = [uid(), uid(), uid(), uid()], WEEK = '2026-12-20';
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const on = () => db.tables.feature_enablements.push({ feature: 'athlete_moved_workout_in_packs', scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-24T00:00:00Z' });
const pack = async () => (await import('@/lib/club/pack-week')).loadPackWeekAggregate(db.client, PACK, { drafts: true });
const club = async () => (await (await import('@/lib/club/summary')).loadClubSummary(db.client, { isStaff: true })).adherence.byPack[0].pct.at(-1);

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00+02:00') }); await import('@/app/api/academy/segments/route'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(async () => {
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  for (const id of RUNNERS) db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z' });
  db.tables.weekly_plans.push({
    id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z',
    parsed_workouts: normalizeParsedWorkouts({ workouts: [{ dayOfWeek: 2, name: 'ריצה', description: '', distanceMinKm: 10, expectedDistanceM: 10_000, steps: [step(10_000)] }] }),
  });
  db.tables.athlete_activities.push({
    id: RUN, athlete_id: RUNNERS[0], start_time: '2026-12-23T06:00:00Z', distance: 10_000, duration: 3000, moving_duration: 3000, average_pace: 300, activity_type: 'running', source: 'garmin', garmin_activity_id: 1,
    laps: Array.from({ length: 10 }, () => ({ distance: 1000, duration: 300, averagePace: 300 })),
  });
  await (await import('@/lib/plans/match-athlete-activities')).matchAthleteActivities(db.client, RUNNERS[0]);
  expect(db.tables.activity_plan_matches).toHaveLength(1);
});

describe("Tuesday's workout on Wednesday", () => {
  it('off: missed in the packs, as before', async () => {
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, sessionsDone: 0, kmDone: 10 });
    expect(await club()).toBe(0);
  });
  it('on: done, in both places, and its km once', async () => {
    on();
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, sessionsDone: 1, sessionsDonePct: 25, kmDone: 10, ranThisWeek: 1 });
    expect(await club()).toBe(25);
  });
  it('the matches were not read: as before, not an error', async () => {
    on();
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'activity_plan_matches') throw new Error('down'); return from(t); }) as typeof from;
    expect(await pack()).toMatchObject({ sessionsDone: 0 });
  });
  it("the coach's step by step, asked by the run, answers with that run", async () => {
    const { GET } = await import('@/app/api/academy/segments/route');
    const ask = async (q: string) => (await GET(new Request(`http://x/api/academy/segments?athleteId=${RUNNERS[0]}&${q}`, { headers: { authorization: 'Bearer x' } }))).json();
    expect(await ask('date=2026-12-22')).toMatchObject({ reason: 'no completed activity on this day' });
    expect(await ask(`activityId=${RUN}`)).toMatchObject({ activityId: RUN, efforts: { lapCount: 10 } });
  });
});
