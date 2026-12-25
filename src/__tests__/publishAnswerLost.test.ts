import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid, type MemoryDbOptions } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * The version is marked as published before anybody is told or sent to. When that write went through and only its answer
 * was lost, it was taken for a failure: no run met the version again, and the trainee was never told (S42 9f3506a6).
 */

const sends = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string } }) => { sends.push(o.athlete.id); return { athleteId: o.athlete.id, athleteName: '', status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { draftVersionOf } = await import('@/lib/plan-builder/draft-version');
const { defaultOpts, publishVersion, runScheduledPlanPublishes, saveDraft } = await import('@/lib/plan-builder/server');
const { notifyAthletes } = await import('@/lib/push');

const WEEK = '2026-10-18';
const A = uid();
const workout = { dayOfWeek: 2, name: 'run', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] };
let fail: MemoryDbOptions['fail'];
const told = () => vi.mocked(notifyAthletes).mock.calls.flatMap(([l]) => l).filter((n) => n.kind === 'plan_published').map((n) => n.athleteId);
const stored = (id: string) => db.tables.weekly_plan_versions.find((v) => v.id === id)!;
/** The write that marks the version as published answers an error; `written` = it went through all the same. */
const loseMark = (id: string, written: boolean) => {
  fail = (q) => {
    const p = q.payload as Record<string, unknown> | null;
    if (q.table !== 'weekly_plan_versions' || q.op !== 'update' || !p?.published_at) return null;
    if (written) Object.assign(stored(id), p);
    return { message: 'timeout' };
  };
};

beforeEach(() => {
  sends.length = 0; fail = undefined;
  vi.mocked(notifyAthletes).mockClear();
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }), weekly_plan_versions: () => ({ id: uid(), created_at: new Date().toISOString() }) },
    fail: (q) => fail?.(q),
  });
  db.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'Trainee', garmin_auth: { t: 1 }, is_academy: true, status: 'active', approved: true, group_id: null });
});

describe('a timed week', () => {
  const tick = () => runScheduledPlanPublishes(db.client as never, new Date('2026-10-11T03:00:00Z'));
  const timed = async () => {
    const d = await saveDraft(db.client as never, WEEK, { workouts: [workout] } as never, 'me', A);
    Object.assign(stored(d.id), { state: 'scheduled', publish_at: '2026-10-11T02:00:00Z', publish_opts: { notify: true, push: true } });
    return d.id;
  };

  it('stored, and only the answer was lost: the trainee is told and gets it, once', async () => {
    loseMark(await timed(), true);
    expect(await tick()).toHaveLength(1);
    expect(await tick()).toEqual([]);
    expect(told()).toEqual([A]);
    expect(sends).toEqual([A]);
  });

  it('not stored: nobody is told', async () => {
    loseMark(await timed(), false);
    await tick();
    expect(told()).toEqual([]);
  });
});

it('a coach who publishes now: the same', async () => {
  const d = await saveDraft(db.client as never, WEEK, { workouts: [workout] } as never, 'me', A);
  loseMark(d.id, true);
  await publishVersion(db.client as never, d, defaultOpts({ notify: true, push: true }), 'me');
  expect(told()).toEqual([A]);
  expect(sends).toEqual([A]);
});

it('a coach who publishes the draft they saw, stored, and neither the answer nor the check came back: it stays published', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const d = await saveDraft(db.client as never, WEEK, { workouts: [workout] } as never, 'me', A);
  loseMark(d.id, true);
  const lost = fail!;
  fail = (q) => lost(q) ?? (q.op === 'select' && q.filters.some((f) => f.startsWith('published_at=eq.')) ? { message: 'timeout' } : null);
  await expect(publishVersion(db.client as never, d, defaultOpts({ notify: true, push: true }), 'me', draftVersionOf(d))).rejects.toThrow('אם הוא מופיע כמפורסם');
  expect(stored(d.id)).toMatchObject({ state: 'published', published_at: expect.any(String) });
  said.mockRestore();
});

it('a publish that failed and could not be put back is said', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const d = await saveDraft(db.client as never, WEEK, { workouts: [workout] } as never, 'me', A);
  fail = (q) => ((q.payload as Record<string, unknown> | null)?.published_at || (q.table === 'weekly_plan_versions' && q.op === 'update' && (q.payload as { state?: string }).state === 'draft') ? { code: '57014', message: 'timeout' } : null);
  await expect(publishVersion(db.client as never, d, defaultOpts({ notify: true, push: true }), 'me', draftVersionOf(d))).rejects.toBeTruthy();
  expect(said.mock.calls.some(([m]) => String(m).includes('was not put back'))).toBe(true);
  said.mockRestore();
});

it('the check that follows a lost answer is asked once more before giving up', async () => {
  const d = await saveDraft(db.client as never, WEEK, { workouts: [workout] } as never, 'me', A);
  loseMark(d.id, true);
  const lost = fail!; let once = true;
  fail = (q) => { const e = lost(q); if (e) return e; if (once && q.op === 'select' && q.filters.some((f) => f.startsWith('published_at=eq.'))) { once = false; return { message: 'timeout' }; } return null; };
  await publishVersion(db.client as never, d, defaultOpts({ notify: true, push: true }), 'me', draftVersionOf(d));
  expect([once, told(), sends]).toEqual([false, [A], [A]]);
});
