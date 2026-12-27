// A week the coach took back is not the runner's, whatever was recorded around it, until it is sent again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NOW, WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));

const { recordLegacyPlanWrite, setIndividualPlanStatus, unpublish } = await import('@/lib/plan-builder/server');
const { splitGivenPlans } = await import('@/lib/plans/given-plan');

let plan = '';
const row = () => w.tables.weekly_plans.find((p) => p.id === plan)!;
const versions = () => w.tables.weekly_plan_versions;
const version = (id: string, n: number, state: string, published_at: string, source: unknown = null) => versions().push({
  id, plan_id: plan, state, week_start: WEEK, athlete_id: 'a', version: n, body: { workouts: [] }, published_at, source,
});
const given = async () => (await splitGivenPlans(w.client as never, [{ ...row() }] as never)).given.length === 1;
const takeBack = () => unpublish(w.client as never, WEEK, 'a');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a', { is_academy: true });
  plan = w.plan('a', [4], 'אישי');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('an older version that was replaced late, after the last publish: taken back is taken back', async () => {
  version('v1', 1, 'superseded', '2026-12-22T10:00:00Z');
  version('v2', 2, 'published', '2026-12-22T09:00:00Z', { kind: 'academy' });
  expect(await given()).toBe(true);
  expect(await takeBack()).toBe(true);
  expect(await given()).toBe(false);
  expect(versions()[1].source).toEqual({ kind: 'academy', takenBackAt: NOW.toISOString(), takenBackWeek: expect.any(String) });
});

it('two versions left live: both go', async () => {
  version('v1', 1, 'published', '2026-12-21T10:00:00Z');
  version('v2', 2, 'published', '2026-12-22T10:00:00Z');
  await takeBack();
  expect(versions().map((v) => v.state)).toEqual(['unpublished', 'unpublished']);
  expect(await given()).toBe(false);
});

it('the version could not be written: the coach gets an error, not "taken back"', async () => {
  version('v1', 1, 'published', '2026-12-22T10:00:00Z');
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, (...a: unknown[]) => unknown>;
    if (t === 'weekly_plan_versions') {
      const real = q.update.bind(q);
      q.update = (x) => Object.assign(real(x) as object, { single: async () => ({ data: null, error: { message: 'timeout' } }), then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok) }) as never;
    }
    return q;
  }) as never;
  await expect(takeBack()).rejects.toThrow('timeout');
});

it("a coach's send that finishes after the take-back does not put the week up again", async () => {
  version('v1', 1, 'published', '2026-12-22T10:00:00Z');
  await takeBack();
  await setIndividualPlanStatus(w.client as never, plan, 'pushed');
  expect(row().status).toBe('draft');
  expect(await given()).toBe(false);
});

it("a send that did not land, then one that did: the week's status follows the send (a status the enum does not have refuses the write)", async () => {
  await setIndividualPlanStatus(w.client as never, plan, 'partial');
  expect(row().status).toBe('partial');
  await setIndividualPlanStatus(w.client as never, plan, 'pushed');
  expect(row().status).toBe('pushed');
  expect(console.error).not.toHaveBeenCalled();
});

it('sent again later: theirs again, also while it is edited', async () => {
  version('v1', 1, 'published', '2026-12-22T10:00:00Z');
  await takeBack();
  vi.setSystemTime(new Date(NOW.getTime() + 60_000));
  await recordLegacyPlanWrite(w.client as never, { weekStart: WEEK, athleteId: 'a', parsed: { workouts: [w.workout(4, 'אישי')] }, status: 'pushed', planId: plan, kind: 'pwa' });
  row().status = 'draft';
  expect(await given()).toBe(true);
});
