import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';

/**
 * The siblings of GET /api/plans (native#329): every read that drops its athlete_id scope
 * to keep working before that migration may do so ONLY on the missing column (42703 /
 * PGRST204 naming athlete_id). Any other error is unknown, not "no group week": the
 * unscoped rows hold trainees' personal weeks.
 *   - GET /api/public/current-plan (public): used to retry unscoped on ANY empty or failed answer
 *   - computeAcademyWeekAdherence's shared (group) plan: used to retry unscoped on any error
 */

type DbError = { code?: string; message: string };
type Call = { table: string; calls: [string, unknown[]][] };
let log: Call[];
// The answer of a weekly_plans read that filters on athlete_id (scoped); null = answer normally.
let scopedError: DbError | null;
let groupWeek: Record<string, unknown> | null;
const TRAINEE = 'trainee-1';
const PERSONAL = { id: 'someone-elses-personal-week', week_start_date: '2026-12-13', parsed_workouts: { workouts: [] }, status: 'pushed', created_at: '2026-12-12T10:00:00Z' };
const GROUP = { id: 'group-week', week_start_date: '2026-12-13', parsed_workouts: { workouts: [] }, status: 'pushed', created_at: '2026-12-12T09:00:00Z' };

const touchesAthleteId = (c: Call) => c.calls.some(([m, a]) => (m === 'is' || m === 'eq' || m === 'in') && a[0] === 'athlete_id');
const isScopedGroupRead = (c: Call) => c.calls.some(([m, a]) => m === 'is' && a[0] === 'athlete_id');
const single = (c: Call) => c.calls.some(([m]) => m === 'maybeSingle' || m === 'single');

function answer(c: Call): { data: unknown; error: DbError | null } {
  const many = (rows: unknown[]) => (single(c) ? { data: rows[0] ?? null, error: null } : { data: rows, error: null });
  if (c.table === 'weekly_plans') {
    if (isScopedGroupRead(c) && scopedError) return { data: null, error: scopedError };
    if (isScopedGroupRead(c)) return many(groupWeek ? [groupWeek] : []);
    if (touchesAthleteId(c)) return many([]); // a trainee's own plans: none here
    return many([PERSONAL, GROUP]); // the UNSCOPED list: newest first, a personal week on top
  }
  if (c.table === 'athletes') return many([{ id: TRAINEE, name: 'T', is_academy: true, group_id: 'g1', approved: true, status: 'active' }]);
  return many([]);
}

function from(table: string) {
  const c: Call = { table, calls: [] };
  log.push(c);
  const proxy: any = new Proxy({}, {
    get: (_t, prop: string) => {
      if (prop === 'then') return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer(c)).then(ok, bad);
      return (...args: unknown[]) => { c.calls.push([prop, args]); return proxy; };
    },
  });
  return proxy;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: {} }) }));
vi.mock('@/lib/groups/pack-history', async (orig) => ({ ...(await orig<object>()), readPackHistory: async () => [] }));
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesFor: async (_db: unknown, t: unknown) => () => t }));

const currentPlan = await import('@/app/api/public/current-plan/route');
const { computeAcademyWeekAdherence } = await import('@/lib/academy/report');

const planReads = () => log.filter((c) => c.table === 'weekly_plans');
const unscopedReads = () => planReads().filter((c) => !touchesAthleteId(c));

const MISSING_COLUMN = { code: '42703', message: 'column weekly_plans.athlete_id does not exist' };
const NOT_MISSING_COLUMN: [string, DbError][] = [
  ['statement timeout', { code: '57014', message: 'canceling statement due to statement timeout' }],
  ['network failure without a code', { message: 'TypeError: fetch failed' }],
  ['an error that only mentions athlete_id', { code: '22P02', message: 'invalid input syntax for athlete_id' }],
  ['a different missing column', { code: '42703', message: 'column weekly_plans.status does not exist' }],
];

beforeEach(() => {
  log = [];
  scopedError = null;
  groupWeek = GROUP;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/public/current-plan athlete_id fallback', () => {
  const get = async () => { const res = await currentPlan.GET(); return { status: res.status, body: await res.json() }; };

  it('answers the group week from the scoped read, without an unscoped query', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.plan.week_start_date).toBe(GROUP.week_start_date);
    expect(unscopedReads()).toHaveLength(0);
  });

  it('missing athlete_id column → the unscoped read, still the coach\'s', async () => {
    scopedError = MISSING_COLUMN;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.plan).not.toBeNull();
    expect(unscopedReads()).toHaveLength(1);
    expect(unscopedReads()[0].calls).toContainEqual(['eq', ['coach_id', COACH_ID]]);
  });

  it('no group week at all → plan: null, never the newest personal week', async () => {
    groupWeek = null;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toEqual({ plan: null });
    expect(unscopedReads()).toHaveLength(0);
  });

  it.each(NOT_MISSING_COLUMN)('%s → 500, no plan, no unscoped query', async (_name, error) => {
    scopedError = error;
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toEqual({ error: 'Failed to load plan' });
    expect(unscopedReads()).toHaveLength(0);
  });
});

describe('computeAcademyWeekAdherence shared-plan athlete_id fallback', () => {
  const run = () => computeAcademyWeekAdherence({ weekStart: '2026-12-13', onlyAthleteId: TRAINEE });
  const matchedPlanIds = () => log.filter((c) => c.table === 'activity_plan_matches')
    .flatMap((c) => c.calls.filter(([m, a]) => m === 'in' && a[0] === 'weekly_plan_id').flatMap(([, a]) => a[1] as string[]));

  it('grades against the scoped group week, without an unscoped query', async () => {
    await run();
    expect(matchedPlanIds()).toEqual([GROUP.id]);
    expect(unscopedReads()).toHaveLength(0);
  });

  it('missing athlete_id column → the unscoped read (no personal rows can exist then)', async () => {
    scopedError = MISSING_COLUMN;
    await run();
    expect(unscopedReads()).toHaveLength(1);
  });

  it('missing weekly_plans table → no shared plan, as before', async () => {
    scopedError = { code: 'PGRST205', message: "Could not find the table 'public.weekly_plans'" };
    await expect(run()).resolves.toMatchObject({ weekStart: '2026-12-13' });
    expect(unscopedReads()).toHaveLength(0);
  });

  it.each(NOT_MISSING_COLUMN)('%s → throws, never grades against the unscoped list', async (_name, error) => {
    scopedError = error;
    await expect(run()).rejects.toBe(error);
    expect(unscopedReads()).toHaveLength(0);
    expect(matchedPlanIds()).not.toContain(PERSONAL.id);
  });
});
