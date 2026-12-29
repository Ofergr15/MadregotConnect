import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * GET /api/runs/meetups/:id shows the workout of the plan a run is linked to. `planId` is taken from the host's request as it
 * is, and the workout was shown to every reader without asking whose week it is or whether it was sent. Synthetic people only.
 */
const schema = Object.fromEntries(Object.entries(expected.tables).map(([t, v]) => [t, Object.keys(v.columns)]));
const HOST = uid(), GUEST = uid(), WEEK = '2026-12-27';
let db: ReturnType<typeof createMemoryDb>;
let me = GUEST;
let failing = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireMember: async () => null }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: me, isStaff: false } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), callerVisibility: async () => ({ hidden: new Set(), sees: () => true }) }));
const { GET } = await import('@/app/api/runs/meetups/[id]/route');

const week = (name: string) => ({ weekStartDate: WEEK, workouts: [{ dayOfWeek: 2, name, type: 'intervals', description: name, steps: [] }] });
const run = (plan: Record<string, unknown>) => {
  const planId = uid(), id = uid();
  db.tables.weekly_plans.push({ id: planId, coach_id: COACH_ID, week_start_date: WEEK, athlete_id: null, status: 'pushed', parsed_workouts: week('Linked'), created_at: '2026-12-25T10:00:00Z', ...plan });
  db.tables.run_meetups.push({ id, host_athlete_id: HOST, date: '2026-12-29', start_time: '18:30', location: 'Park', visibility: 'club', audience: 'club', status: 'open', plan_id: planId, plan_day: 2 });
  return id;
};
const plan = async (id: string, as = GUEST) => {
  me = as;
  const res = await GET(new Request('http://x/'), { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  return ((await res.json()) as { plan: { title: string } | null }).plan?.title ?? null;
};

beforeEach(() => {
  failing = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createMemoryDb({ schema, fail: (q) => (q.table === failing ? { code: '57014', message: 'timeout' } : null) });
  db.tables.athletes.push({ id: HOST, name: 'Synthetic Host', group_id: null, status: 'active' }, { id: GUEST, name: 'Synthetic Guest', group_id: null, status: 'active' });
});

describe('the workout of a run that is linked to a plan', () => {
  it("the club's published week is shown to everybody, as before", async () => {
    const id = run({});
    expect(await plan(id)).toBe('Linked');
    expect(await plan(id, HOST)).toBe('Linked');
  });
  it("a draft of the club's week that was never sent is shown to nobody", async () => {
    const id = run({ status: 'draft' });
    expect(await plan(id)).toBeNull();
    expect(await plan(id, HOST)).toBeNull();
  });
  it('a personal week is shown to its own runner only', async () => {
    const id = run({ athlete_id: HOST });
    expect(await plan(id)).toBeNull();
    expect(await plan(id, HOST)).toBe('Linked');
  });
  it("somebody else's personal week is shown to neither the host nor the guest", async () => {
    const id = run({ athlete_id: uid() });
    expect(await plan(id)).toBeNull();
    expect(await plan(id, HOST)).toBeNull();
  });
  it('a plan that could not be read leaves the run on screen, without a workout', async () => {
    const id = run({});
    failing = 'weekly_plans';
    expect(await plan(id)).toBeNull();
  });
});
