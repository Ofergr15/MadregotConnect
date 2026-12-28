// What the week table asks for, on the real route and sender with a Garmin account in memory: one person's workout goes to another day beside
// the day's own, and the message on the phone is the one the confirm step showed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const told = vi.hoisted(() => [] as Array<{ athleteId: string; kind: string; copy: (l: 'he' | 'en') => { title: string; body: string } }>);
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: never) => { told.push(o); }, notifyAthletes: async () => [] }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));

const { POST } = await import('@/app/api/garmin/push-workouts/route');
const { packCopies } = await import('@/lib/plans/pack-copies');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { linesFor, messagesOf, planMove, planSend, replacedFor, sendPeople } = await import('@/lib/web-admin/week-send');

const TUE = 2, THU = 4, KEY = 'day-2-part-1-single';
let plan: string;
const copies = () => packCopies(w.tables.weekly_plans[0].parsed_workouts)!;
const people = () => sendPeople(w.tables.athletes.map((a) => ({ id: a.id, name: a.name, status: a.status, group_id: a.group_id, hasGarmin: true })) as never, [{ id: 'g1', marathonGoal: '2:30' }, { id: 'g2', marathonGoal: '2:35' }, { id: 'g3', marathonGoal: '2:45' }] as never);
const nobodyRan = { done: new Set<string>(), dates: new Set<string>(), free: new Set<string>() };
const runners = async () => (await planWatchStatus(plan, WEEK)).runners;
const post = async (p: ReturnType<typeof planSend>, typed: Record<string, string> = {}) => {
  const lines = linesFor(p.batches, typed);
  const shown = messagesOf(p, replacedFor(p, await runners()), lines, { week: WEEK, today: dateOf(0), qualityDows: [] });
  told.length = 0;
  const res = await POST(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ planId: plan, weekStartDate: WEEK, notifyAthletes: true, batches: p.batches, wholeWeek: false, notifyLines: lines }) }) as never);
  return { shown, status: res.status, body: await res.json() };
};
const move = async (to = THU) => planMove(copies(), people(), { id: 'a', key: KEY, to }, WEEK, dateOf(0), nobodyRan, await runners());
const read = () => told.map((o) => o.copy('he'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a');
  plan = w.plan(null, [], '');
  w.tables.weekly_plans[0].parsed_workouts = { workouts: [w.workout(TUE, 'tempo in the park'), w.workout(THU, 'long and easy')] };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const later = () => vi.setSystemTime(Date.now() + 60_000);

describe('one person, Tuesday to Thursday', () => {
  it('the week is on the watch: the copy of Tuesday goes, and Thursday keeps its own', async () => {
    expect((await post(planSend(copies(), people(), new Set(['a']), [TUE, THU]))).body.results).toMatchObject([{ status: 'success' }]);
    expect(onAccount()).toEqual([`${dateOf(TUE)} tempo in the park`, `${dateOf(THU)} long and easy`]);
    later();
    const { shown, body } = await post(await move(), { '4:1': 'moved for you' });
    expect(body.results).toMatchObject([{ status: 'success' }]);
    expect(onAccount()).toEqual([`${dateOf(THU)} long and easy`, `${dateOf(THU)} tempo in the park`]);
    // Its key is still Tuesday's: a run from the watch is of that workout of the plan.
    expect(w.tables.workout_deliveries.filter((r) => r.status === 'success').map((r) => [r.workout_date, r.workout_key]).sort()).toEqual([[dateOf(THU), KEY], [dateOf(THU), 'day-4-part-1-single']]);
    expect(shown).toHaveLength(1);
    expect(shown[0].body).toContain('moved for you');
    expect(read()).toEqual([{ title: shown[0].title, body: shown[0].body }]);
    // The coach's page: Tuesday is not missing, and nothing failed.
    expect((await runners())[0]).toMatchObject({ state: 'ok', error: null });
  });
  it('nothing was sent before: that workout alone, on Thursday', async () => {
    const { shown } = await post(await move());
    expect(onAccount()).toEqual([`${dateOf(THU)} tempo in the park`]);
    expect(read()).toEqual([{ title: shown[0].title, body: shown[0].body }]);
  });
  it('moved once more: it is on one day alone', async () => {
    await post(await move()); later();
    const { shown } = await post(await move(5));
    expect(onAccount()).toEqual([`${dateOf(5)} tempo in the park`]);
    expect(shown).toHaveLength(2); // Thursday has a workout of its own: which of the two is there is not known
    expect(shown).toContainEqual({ ...read()[0], names: ['a'] });
  });
});

describe('the line, and the message without one', () => {
  it.each([[{}, [TUE]], [{ '2:1': 'my line' }, [TUE]], [{ '2:1': 'x'.repeat(200) }, [TUE]], [{ '2:1': 'x'.repeat(80), '4:1': 'y'.repeat(80) }, [TUE, THU]]] as Array<[Record<string, string>, number[]]>)('is read as it was shown (%#)', async (typed, days) => {
    const { shown } = await post(planSend(copies(), people(), new Set(['a']), days), typed);
    expect(read()).toEqual([{ title: shown[0].title, body: shown[0].body }]);
  });
});
