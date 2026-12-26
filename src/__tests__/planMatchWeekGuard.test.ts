import { beforeEach, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/** PUT api/plans/[planId]/matches takes a run of the plan's own week only: every run GET lists for it, and no other. */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: { email: 'staff@x.test', isStaff: true } }) }));

const ME = uid(), PLAN = uid(), PACK = uid();
const ctx = { params: Promise.resolve({ planId: PLAN }) };
const route = () => import('@/app/api/plans/[planId]/matches/route');
const put = async (activityId: string, workoutKey: string | null) => {
  const res = await (await route()).PUT(new Request('https://x.test/', { method: 'PUT', body: JSON.stringify({ activityId, workoutKey }) }), ctx);
  return { status: res.status, body: await res.json() };
};
const run = (start_time: string) => { const id = uid(); db.tables.athlete_activities.push({ id, athlete_id: ME, start_time, distance: 10_000, activity_type: 'running', source: 'garmin' }); return id; };
const listed = async () => ((await (await (await route()).GET(new Request('https://x.test/'), ctx)).json()).activities as Array<{ id: string }>).map((a) => a.id);
const key = () => (db.tables.weekly_plans[0].parsed_workouts as { workouts: Array<{ workoutKey: string }> }).workouts[0].workoutKey;

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true });
  db.tables.weekly_plans.push({
    id: PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', status: 'pushed',
    parsed_workouts: normalizeParsedWorkouts({ workouts: [{ dayOfWeek: 6, name: 'ריצה', description: '', distanceMinKm: 10, steps: [] }] }),
  });
});

it.each([
  ['the first minute of the first day', '2026-12-13T00:00:00+00:00'],
  ['the middle of the week', '2026-12-16T06:00:00Z'],
  ['late on the last evening', '2026-12-19T23:59:59+00:00'],
  ['late on the last evening, with a fraction', '2026-12-19T23:59:59.9+00:00'],
])('%s: GET lists it, and it can be matched and cleared', async (_n, at) => {
  const id = run(at);
  expect(await listed()).toEqual([id]);
  expect((await put(id, key())).status).toBe(200);
  expect(db.tables.activity_plan_matches).toMatchObject([{ activity_id: id, weekly_plan_id: PLAN, workout_key: key(), match_method: 'manual' }]);
  expect(await put(id, null)).toEqual({ status: 200, body: { match: null } });
  expect(db.tables.activity_plan_matches).toEqual([]);
});

it.each([
  ['the last minute before the week', '2026-12-12T23:59:59+00:00'],
  ['the Sunday after', '2026-12-20T00:00:00+00:00'],
  ['another month', '2026-11-16T06:00:00Z'],
])('%s: not listed, refused, and no row changes', async (_n, at) => {
  const id = run(at), other = run('2026-12-19T06:00:00Z');
  const row = (activity_id: string, weekly_plan_id: string, workout_key: string) => db.tables.activity_plan_matches.push({ id: uid(), activity_id, athlete_id: ME, weekly_plan_id, workout_key, group_number: 1, match_method: 'auto', score: 90 });
  row(id, uid(), 'day-0-part-1-single'); row(other, PLAN, key());
  const before = JSON.stringify(db.tables);
  expect(await listed()).toEqual([other]);
  for (const k of [key(), null, `none:${id}`]) {
    expect(await put(id, k)).toMatchObject({ status: 400, body: { code: 'run_not_in_plan_week' } });
    expect(JSON.stringify(db.tables)).toBe(before);
  }
});
