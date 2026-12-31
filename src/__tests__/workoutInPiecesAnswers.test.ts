import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Item 149, what the screens are told: a grade that is of several recordings comes with their km (`togetherKm`) and how many
 * they were (`togetherPieces`), in every answer that has the grade and to nobody else. Switch off: the answers of before,
 * to the letter. The snapshot was written by the code before these fields.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let who: string;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: who, isStaff: false, isSuperUser: false, role: 'runner', roles: [] } }),
}));

const RUNNER = uid(), MATE = uid(), GROUP = uid(), PLAN = uid(), WEEK = '2026-12-20', TUE = '2026-12-22';
const WARM = uid(), MAIN = uid(), COOL = uid();
const NAMES: Record<string, string> = { [RUNNER]: 'runner', [MATE]: 'mate', [GROUP]: 'group', [PLAN]: 'plan', [WARM]: 'warm', [MAIN]: 'main', [COOL]: 'cool' };
const step = (type: string, m: number, pace?: number) => ({
  order: 1, type, durationType: 'distance', durationValue: m, ...(pace ? { targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 } : { targetType: 'no_target' }),
});
const tempo = { dayOfWeek: 2, name: 'טמפו 8 ק״מ', description: '', distanceMinKm: 12, steps: [step('warmup', 2000), step('interval', 8000, 240), step('cooldown', 2000)] } as unknown as ParsedWorkout;
const run = (id: string, clock: string, km: number, pace = 330, more: object = {}) => ({
  id, athlete_id: RUNNER, start_time: `${TUE}T${clock}:00Z`, distance: km * 1000, duration: km * pace, moving_duration: km * pace, average_pace: pace, activity_type: 'running', source: 'garmin', ...more,
});

const on = (set_at = '2026-12-21T09:00:00Z') => db.tables.feature_enablements.push({ feature: 'athlete_workout_pieces', scope_type: 'club', scope_id: '*', enabled: true, set_at });
const text = async (r: Response) => `${r.status} ${Object.entries(NAMES).reduce((s, [id, name]) => s.replaceAll(id, name), await r.text())}`;
const json = (s: string) => JSON.parse(s.slice(4));
const scores = async () => text(await (await import('@/app/api/me/plan-scores/route')).GET(new Request(`http://x/api/me/plan-scores?weekStart=${WEEK}`)));
const execution = async (q: string) => text(await (await import('@/app/api/plan-execution/route')).GET(new Request(`http://x/api/plan-execution?${q}`)));
const segments = async () => text(await (await import('@/app/api/academy/segments/route')).GET(new Request(`http://x/api/academy/segments?verdict=1&athleteId=${RUNNER}&date=${TUE}&activityId=${MAIN}`)));
const feed = async () => text(Response.json([...await (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(db.client, db.tables.athlete_activities as never, { athleteId: who, isStaff: false })]));
const push = async () => (await import('@/lib/plan-execution/run-page-score')).runPageScore(db.client, MAIN);
const answers = async () => ({
  scores: await scores(), one: await execution(`activityId=${MAIN}`), many: await execution(`ids=${WARM},${MAIN},${COOL}`), segments: await segments(), feed: await feed(), push: await push(),
});

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00+02:00') });
  await import('@/app/api/academy/segments/route');
}, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(async () => {
  who = RUNNER;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  for (const id of [RUNNER, MATE]) db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true });
  const parsed = normalizeParsedWorkouts({ workouts: [tempo] });
  db.tables.weekly_plans.push({ id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: parsed });
  // Matched by hand, so /api/plan-execution grades the run with the switch off too.
  const key = JSON.stringify(parsed).match(/"workoutKey":"([^"]+)"/)![1];
  db.tables.activity_plan_matches.push({ id: uid(), activity_id: MAIN, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: key, group_number: 1, match_method: 'manual' });
  const runs = [run(WARM, '06:00', 2), run(MAIN, '06:15', 8, 245, { laps: [{ distance: 8000, duration: 1960, averagePace: 245 }] }), run(COOL, '06:50', 2)];
  db.tables.athlete_activities.push(...runs.map((r, i) => ({ garmin_activity_id: 9000 + i, ...r })));
});

describe('switch off: every answer as before, to the letter', () => {
  it('never turned on', async () => {
    expect(await answers()).toMatchSnapshot('off');
  });

  it('turned on only after that run', async () => {
    on(`${TUE}T04:00:00Z`);
    expect(await answers()).toMatchSnapshot('after');
  });
});

describe('switch on', () => {
  const FACTS = { togetherKm: 12, togetherPieces: 3 };
  beforeEach(() => { on(); });

  it('every answer with the grade has the km of all the pieces and their number', async () => {
    const a = await answers();
    expect(json(a.scores).scores).toEqual([
      { activityId: 'warm', score: null, paceStatus: null }, expect.objectContaining({ activityId: 'main', score: 100, ...FACTS }), { activityId: 'cool', score: null, paceStatus: null },
    ]);
    expect(json(a.one).verdict).toMatchObject({ activityId: 'main', ...FACTS });
    const [warm, main, cool] = json(a.many).summaries;
    expect(main).toMatchObject({ activityId: 'main', ...FACTS });
    for (const side of [warm, cool]) expect(side).not.toHaveProperty('togetherKm');
    expect(json(a.segments)).toMatchObject(FACTS);
    expect(json(a.segments).verdict).not.toHaveProperty('togetherKm');
    expect(json(a.feed)).toEqual([['main', expect.objectContaining(FACTS)]]);
    expect(a.push).toMatchObject({ score: 100 });
  });

  it('two pieces are two', async () => {
    db.tables.athlete_activities = db.tables.athlete_activities.filter((r) => r.id !== COOL);
    expect(json(await scores()).scores[1]).toMatchObject({ togetherKm: 10, togetherPieces: 2 });
  });

  it('a stored pace is ignored (31.12.2026): the score and the pieces show', async () => {
    db.tables.feed_items.push({ id: uid(), activity_id: MAIN, athlete_id: RUNNER, payload: { hiddenFields: ['pace'] } });
    const row = json(await scores()).scores[1];
    expect(row).toMatchObject({ activityId: 'main', score: 100, ...FACTS });
    expect(row).not.toHaveProperty('paceHidden');
  });

  it('another runner gets none of it', async () => {
    who = MATE;
    expect(await execution(`activityId=${MAIN}`)).toBe('403 {"error":"forbidden"}');
    expect(await execution(`ids=${MAIN}`)).toBe('200 {"summaries":[]}');
    expect(json(await scores()).scores).toEqual([]);
    expect(json(await feed())).toEqual([]);
    expect(await segments()).not.toContain('together');
  });
});
