import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

// GET /api/activities/details?include=plan_kind: the run page says the word of the runs list
// (GET /api/activities?include=plan_kind) for the same run, and only to who gets it there: the
// runner and staff. Synthetic plan and runs.
type Row = Record<string, unknown>;
const TUE = '00000000-0000-4000-8000-0000000000a1';
const COPY_ID = '00000000-0000-4000-8000-0000000000a2';
const RUNNER = 'runner';

const h = vi.hoisted(() => ({
  caller: {} as Record<string, unknown>,
  matches: [] as Record<string, unknown>[],
  fail: '' as string,
  read: [] as string[],
  cols: [] as string[],
  twice: false,
  asked: '',
  web: false as boolean | 'fails',
}));

const step = (order: number, type: string, meters: number, more: Row = {}) =>
  ({ order, type, durationType: 'distance', durationValue: meters, targetType: 'no_target', ...more });
const group = (km: number) => ({ workouts: [
  { dayOfWeek: 2, name: 'יום שלישי - בוקר', steps: [
    step(1, 'warmup', 3000),
    { ...step(2, 'interval', 0), repeatCount: 10, repeatSteps: [step(1, 'interval', 1200), step(2, 'recovery', 300)] },
    step(3, 'cooldown', 2000)] },
  { dayOfWeek: 6, name: 'יום שבת', steps: [step(1, 'active', km * 1000)] },
] });
const KEY = (day: number) => `day-${day}-part-1-single`;
const PLANS = [{ id: 'w1', parsed_workouts: { group1: group(24), group2: group(18), group3: group(14) } }];
const run = (id: string, source: string) => ({
  id, athlete_id: RUNNER, source, activity_name: 'ריצת בוקר', activity_type: 'running', start_time: '2026-12-22T05:30:00',
  distance: 21300, duration: 6000, moving_duration: 5900, average_pace: 290, average_hr: 150, max_hr: 170, calories: 900,
  gps_points: [], laps: [], splits: [], has_polyline: false, athletes: { name: 'R', avatar_url: null }, shoes: null, elapsed_duration: 6000,
});
const RUNS = [run(TUE, 'garmin'), run(COPY_ID, 'strava')];
const match = (activity_id: string, workout_key: string, group_number: number | null = 2) => ({ activity_id, weekly_plan_id: 'w1', workout_key, group_number });

function from(table: string) {
  h.read.push(table);
  const b: Row = {};
  for (const m of ['order', 'limit', 'eq', 'or', 'gte', 'lte', 'lt', 'in', 'not', 'neq', 'is']) b[m] = () => b;
  b.select = (cols: string) => { if (table === 'athlete_activities') h.cols.push(cols); return b; };
  const failed = { data: null, error: { message: 'x' } };
  const day = h.twice ? RUNS : RUNS.slice(0, 1);
  const data = table === 'activity_plan_matches' ? h.matches : table === 'weekly_plans' ? PLANS : table === 'athlete_activities' ? day : [];
  b.maybeSingle = async () => ({ data: table === 'athlete_activities' ? RUNS.find((r) => r.id === h.asked) : null, error: null });
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
    Promise.resolve(h.fail === table ? failed : { data, error: null }).then(ok, bad);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: vi.fn(async () => ({ denied: null, caller: h.caller })),
}));
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: vi.fn(async () => false), seesPending: () => false }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: vi.fn(async (key: string) => {
    if (key !== 'web_run_kind_from_plan') return false;
    if (h.web === 'fails') throw new Error('not read');
    return h.web;
  }),
}));
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: vi.fn(async () => null) }));
vi.mock('@/lib/activities/quality-name', () => ({ qualityNames: vi.fn(async () => new Map()) }));

const RUNNER_CALLER = { athleteId: RUNNER, isStaff: false, isSuperUser: false };
const STAFF = { athleteId: 'coach', isStaff: true, isSuperUser: false };
const TEAMMATE = { athleteId: 'teammate', isStaff: false, isSuperUser: false };

async function activity(include: string | null): Promise<Row> {
  const { GET } = await import('@/app/api/activities/details/route');
  const res = await GET(new Request(`http://x/api/activities/details?activityId=${h.asked}${include ? `&include=${include}` : ''}`));
  expect(res.status).toBe(200);
  const body = await res.json();
  expectIosContract('activities.details', body);
  return body.activity as Row;
}

beforeEach(() => {
  Object.assign(h, { caller: RUNNER_CALLER, matches: [match(TUE, KEY(2))], fail: '', read: [], cols: [], twice: false, asked: TUE, web: false });
});

describe('activities/details, include=plan_kind', () => {
  it('names the run by the plan, to the runner and to staff', async () => {
    expect((await activity('plan_kind')).plan_kind).toBe('quality');
    h.caller = STAFF;
    expect((await activity('plan_kind')).plan_kind).toBe('quality');
    expect((await activity('hr,plan_kind')).plan_kind).toBe('quality');
  });

  it('is the word of the runs list for the same run', async () => {
    const { runPlanKinds } = await import('@/lib/plans/run-plan-kind');
    const { createServerClient } = await import('@/lib/supabase/server');
    for (const m of [match(TUE, KEY(2)), match(TUE, KEY(6)), match(TUE, KEY(6), 1), match(TUE, KEY(6), null), match(TUE, KEY(3))]) {
      h.matches = [m];
      const list = await runPlanKinds(createServerClient(), RUNS.slice(0, 1));
      expect((await activity('plan_kind')).plan_kind, JSON.stringify(m)).toBe(list?.get(TUE));
    }
  });

  it('says nothing to a teammate, and reads no plan for them', async () => {
    h.caller = TEAMMATE;
    expect(await activity('plan_kind')).not.toHaveProperty('plan_kind');
    expect(h.read).not.toContain('activity_plan_matches');
    expect(h.read).not.toContain('weekly_plans');
  });

  it('is not said, and nothing more is read, unless asked for', async () => {
    for (const include of [null, 'hr', 'steps', 'plan']) {
      h.read = []; h.cols = [];
      expect(await activity(include), String(include)).not.toHaveProperty('plan_kind');
      expect(h.read).not.toContain('activity_plan_matches');
      expect(h.read).not.toContain('weekly_plans');
      expect(h.cols).toContain('id, athlete_id, start_time, distance');
    }
    const before = h.read.filter((t) => t === 'athlete_activities').length;
    h.read = [];
    await activity('plan_kind');
    expect(h.read.filter((t) => t === 'athlete_activities').length).toBeLessThanOrEqual(before);
  });

  it('is left off without a match and when a read fails; the run still answers', async () => {
    h.matches = [];
    expect(await activity('plan_kind')).not.toHaveProperty('plan_kind');
    h.matches = [match(TUE, KEY(2))];
    for (const table of ['activity_plan_matches', 'weekly_plans', 'athlete_activities']) {
      h.fail = table;
      expect(await activity('plan_kind'), table).not.toHaveProperty('plan_kind');
    }
  });

  it('answers the website only while its own switch is on, and to the same people', async () => {
    for (const web of [false, 'fails'] as const) {
      h.web = web; h.read = [];
      expect(await activity('plan_kind_web')).not.toHaveProperty('plan_kind');
      expect(h.read).not.toContain('activity_plan_matches');
    }
    h.web = true;
    expect((await activity('plan_kind_web')).plan_kind).toBe('quality');
    h.caller = STAFF;
    expect((await activity('plan_kind_web')).plan_kind).toBe('quality');
    h.caller = TEAMMATE;
    expect(await activity('plan_kind_web')).not.toHaveProperty('plan_kind');
  });

  it('gives a run recorded twice one word, whichever recording is opened', async () => {
    h.twice = true;
    for (const id of [TUE, COPY_ID]) {
      h.asked = id;
      expect((await activity('plan_kind')).plan_kind, id).toBe('quality');
    }
    // Each matched on its own: neither takes the other's.
    h.matches = [match(TUE, KEY(2)), match(COPY_ID, KEY(6))];
    expect((await activity('plan_kind')).plan_kind).not.toBe('quality');
  });
});
