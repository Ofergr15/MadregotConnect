import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { normalizePlanStatus, PLAN_STATUS_VALUES } from '@/lib/plans/plan-status';

// R16: POST/PUT /api/plans passed the client's status straight into weekly_plans.status, a Postgres
// enum (draft | pushed | partial). An old client's 'published' — or any other value — failed the write
// with 22P02 and the route answered 500. Now: 'published' → 'pushed', anything else → 400, no write.
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('next/server', async (orig) => ({ ...(await orig<any>()), after: (job: () => Promise<void>) => { later.push(job); } }));
/** What the route does after its reply: run only by the test that asks. */
const later: Array<() => Promise<void>> = [];
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/week-setup/server', () => ({ logWeek: async () => { said.push('log'); }, tellWeekAdmins: async () => { said.push('tell'); } }));
const said: string[] = [];
const recorded: Array<{ status: unknown }> = [];
vi.mock('@/lib/plan-builder/server', () => ({ recordLegacyPlanWrite: async (_db: unknown, w: { status: unknown }) => { recorded.push(w); } }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false, email: 'me' } }),
}));
vi.mock('@/lib/academy/pairing-server', () => ({ academyTraineesNotYours: async () => [] }));
const plans = await import('@/app/api/plans/route');

const ENUM = new Set<string>(PLAN_STATUS_VALUES);
const W = '2026-12-20';
const wk = { workouts: [{ dayOfWeek: 1, name: 'easy', steps: [] }] };

beforeEach(() => {
  recorded.length = 0;
  said.length = 0;
  later.length = 0;
  db = createMemoryDb({
    schema: { weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'original_input', 'parsed_workouts', 'status', 'created_at'] },
    defaults: { weekly_plans: () => ({ id: uid(), athlete_id: null }) },
  });
});
const post = (b: Record<string, unknown>) => plans.POST(new Request('http://x/api/plans', { method: 'POST', body: JSON.stringify({ coach_id: COACH_ID, week_start_date: W, parsed_workouts: wk, ...b }) }) as never);
const put = (b: Record<string, unknown>) => plans.PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify(b) }) as never);
const rows = () => db.tables.weekly_plans as any[];

describe('normalizePlanStatus', () => {
  it('keeps every enum value, maps published to pushed, refuses the rest', () => {
    for (const s of PLAN_STATUS_VALUES) expect(normalizePlanStatus(s)).toEqual({ ok: true, status: s });
    expect(normalizePlanStatus('published')).toEqual({ ok: true, status: 'pushed' });
    for (const bad of ['Pushed', 'sent', 'scheduled', '', ' draft', 7, true, {}, null, undefined]) {
      expect(normalizePlanStatus(bad).ok, String(bad)).toBe(false);
    }
  });
  it('the refusal names the value and the allowed ones, in gender-neutral Hebrew', () => {
    const r = normalizePlanStatus('sent');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('sent');
      expect(r.error).toContain('draft, pushed, partial');
      expect(r.error).not.toMatch(/\/ת|\/ה\b/);
    }
  });
});

describe('POST /api/plans status', () => {
  it("an old client's 'published' is stored and recorded as 'pushed' (201, not 500)", async () => {
    const r = await post({ status: 'published' });
    expect(r.status).toBe(201);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].status).toBe('pushed');
    expect((await r.json()).plan.status).toBe('pushed');
    expect(recorded.map((w) => w.status)).toEqual(['pushed']);
  });
  it('enum values pass through unchanged; omitted and null default to draft', async () => {
    for (const [i, s] of (['draft', 'pushed', 'partial'] as const).entries()) {
      expect((await post({ status: s, week_start_date: `2026-12-0${i + 1}` })).status).toBe(201);
    }
    expect((await post({ week_start_date: '2026-11-01' })).status).toBe(201);
    expect((await post({ status: null, week_start_date: '2026-11-08' })).status).toBe(201);
    expect(rows().map((r) => r.status)).toEqual(['draft', 'pushed', 'partial', 'draft', 'draft']);
  });
  it('any other value is a 400 with a clear error and writes nothing', async () => {
    for (const bad of ['sent', 'PUSHED', '', 3, ['pushed']]) {
      const r = await post({ status: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      const body = await r.json();
      expect(body.code).toBe('invalid_plan_status');
      expect(body.error).toContain('draft, pushed, partial');
    }
    expect(rows()).toEqual([]);
    expect(recorded).toEqual([]);
  });
});

it('a week imported from its file is logged and tells nobody; any other save tells the admins as before', async () => {
  const told = async (b: Record<string, unknown>) => { await post(b); for (const job of later.splice(0)) await job(); };
  await told({ quiet: true });
  expect(said).toEqual(['log']);
  await told({ week_start_date: '2026-11-01' });
  await told({ week_start_date: '2026-11-08', quiet: 'yes' });
  expect(said).toEqual(['log', 'log', 'tell', 'log', 'tell']);
});

describe('PUT /api/plans status', () => {
  beforeEach(() => {
    db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: wk, status: 'draft' });
  });
  it("'published' is written as 'pushed'", async () => {
    const r = await put({ plan_id: 'p', status: 'published' });
    expect(r.status).toBe(200);
    expect(rows()[0].status).toBe('pushed');
    expect(recorded.map((w) => w.status)).toEqual(['pushed']);
  });
  it('an enum value is written as is', async () => {
    expect((await put({ plan_id: 'p', status: 'partial' })).status).toBe(200);
    expect(rows()[0].status).toBe('partial');
  });
  it('an unknown value is a 400 and the row is untouched (workouts too)', async () => {
    const r = await put({ plan_id: 'p', status: 'archived', parsed_workouts: { workouts: [] } });
    expect(r.status).toBe(400);
    expect((await r.json()).code).toBe('invalid_plan_status');
    expect(rows()[0]).toMatchObject({ status: 'draft', parsed_workouts: wk });
    expect(recorded).toEqual([]);
  });
  it('a workouts-only PUT leaves the status alone', async () => {
    expect((await put({ plan_id: 'p', parsed_workouts: wk })).status).toBe(200);
    expect(rows()[0].status).toBe('draft');
  });
  it('every status written by either verb is a plan_status value', async () => {
    await put({ plan_id: 'p', status: 'published' });
    await post({ status: 'published', week_start_date: '2026-11-15' });
    for (const r of rows()) expect(ENUM.has(r.status)).toBe(true);
  });
});
