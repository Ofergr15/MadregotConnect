// R128-07: staff wrote a runner a second workout in the same week, and the first one was deleted with the record of what
// was sent. The real save and the real send, on a fake Garmin account; synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'coach', isSuperUser: true } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));

const { PersonalWeekUnclear, personalDates, savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { POST } = await import('@/app/api/staff/personal-workout/route');

const THU = dateOf(4), FRI = dateOf(5), SAT = dateOf(6);
const A = '11111111-1111-4111-8111-111111111111';
const mine = () => w.tables.weekly_plans.filter((p) => p.athlete_id === A);
const names = () => (mine()[0].parsed_workouts as any).workouts.map((x: any) => `${x.dayOfWeek} ${x.name}`).sort();
const save = (date: string, name: string) => savePersonalWorkout(w.client as never, A, date, { ...w.workout(0, name), workoutKey: `personal-${date}` } as never);
const saveAndSend = async (date: string, name: string) => { const { planId } = await save(date, name); await pushOwnWeek(A, WEEK, { planId, date }); return planId; };

describe.each([true, false])('in the academy: %s', (is_academy) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld();
    w.runner(A, { is_academy, birth_date: '1980-01-01', is_youth: false });
    w.plan(null, [2, 4, 6], 'מועדון');
  });
  afterEach(() => { vi.useRealTimers(); });

  it('the race on Friday leaves Thursday\'s short run, in the plan, on the watch and in the record', async () => {
    const id = await saveAndSend(THU, 'קצר');
    expect(await saveAndSend(FRI, 'מרוץ')).toBe(id);
    expect(mine()).toHaveLength(1);
    expect(names()).toEqual(['2 מועדון', '4 קצר', '5 מרוץ', '6 מועדון']);
    expect(personalDates(mine()[0], WEEK)).toEqual([THU, FRI]);
    expect(onAccount()).toEqual(expect.arrayContaining([`${THU} קצר`, `${FRI} מרוץ`]));
    expect(w.tables.workout_deliveries.filter((d) => d.workout_date === THU && d.status === 'success').map((d) => d.plan_id)).toEqual([id]);
  });

  it('the same day written again is a correction: one workout there, also on the watch', async () => {
    await saveAndSend(THU, 'קצר'); await saveAndSend(FRI, 'מרוץ'); await saveAndSend(FRI, 'מרוץ מתוקן');
    expect(names()).toEqual(['2 מועדון', '4 קצר', '5 מרוץ מתוקן', '6 מועדון']);
    expect(onAccount().filter((x) => x.startsWith(FRI))).toEqual([`${FRI} מרוץ מתוקן`]);
  });

  it('a correction that did not go: never "it is on Garmin", though the old version is', async () => {
    const post = async (name: string) => (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: A, date: FRI, workout: { name, steps: [{ durationType: 'open' }] } }) }))).json();
    expect(await post('מרוץ')).toMatchObject({ push: 'ok', onGarmin: true });
    garmin.fail = 'Garmin said no';
    expect(await post('מתוקן')).toMatchObject({ push: 'failed', onGarmin: false });
    garmin.fail = null;
    expect(await post('מתוקן')).toMatchObject({ push: 'ok', onGarmin: true });
    expect(onAccount().filter((x) => x.startsWith(FRI))).toEqual([`${FRI} מתוקן`]);
  });

  it('the other days are the club\'s as they are now, not as they were', async () => {
    await save(THU, 'קצר');
    for (const x of (w.tables.weekly_plans.find((p) => !p.athlete_id)!.parsed_workouts as any).workouts) x.name = 'חדש';
    await save(FRI, 'מרוץ');
    expect(names()).toEqual(['2 חדש', '4 קצר', '5 מרוץ', '6 חדש']);
  });

  it('a write that fails leaves the first as it was', async () => {
    await saveAndSend(THU, 'קצר');
    const before = JSON.stringify(w.tables.weekly_plans);
    const from = w.client.from;
    w.client.from = (t: string) => { const q = from(t); if (t === 'weekly_plans') for (const op of ['insert', 'update']) q[op] = () => { const c: any = {}; for (const m of ['eq', 'select', 'single']) c[m] = () => c; c.then = (ok: any) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok); return c; }; return q; };
    await expect(save(FRI, 'מרוץ')).rejects.toThrow('timeout');
    expect(JSON.stringify(w.tables.weekly_plans)).toBe(before);
  });

  describe('a week that does not say which days are the runner\'s (the SQL, or before 12-24)', () => {
    const old = (o: Record<number, unknown>) => {
      const club = (w.tables.weekly_plans.find((p) => !p.athlete_id)!.parsed_workouts as any).workouts.filter((x: any) => !(x.dayOfWeek in o));
      return w.plan(A, [], '', { status: 'draft' }, { workouts: [...structuredClone(club), ...Object.values(o)], manual: true });
    };
    it('this screen\'s own day is known by its key, and stays', async () => {
      const id = old({ 4: { ...w.workout(4, 'קצר'), workoutKey: `personal-${THU}` } });
      expect((await save(FRI, 'מרוץ')).planId).toBe(id);
      expect(names()).toEqual(['2 מועדון', '4 קצר', '5 מרוץ', '6 מועדון']);
    });
    it('only that day is the runner\'s: written again, as before', async () => {
      old({ 5: w.workout(5, 'מרוץ') });
      await save(FRI, 'מתוקן');
      expect(names()).toEqual(['2 מועדון', '4 מועדון', '5 מתוקן', '6 מועדון']);
    });
    it('another day could be the runner\'s: refused in words, and nothing is written or sent', async () => {
      old({ 6: w.workout(6, 'ארוך') });
      const before = JSON.stringify(w.tables.weekly_plans);
      await expect(save(FRI, 'מרוץ')).rejects.toBeInstanceOf(PersonalWeekUnclear);
      const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: A, date: FRI, workout: { name: 'x', steps: [{ durationType: 'open' }] } }) }));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/Nothing was changed/);
      expect(JSON.stringify(w.tables.weekly_plans)).toBe(before);
      expect(onAccount()).toEqual([]);
      expect((await save(SAT, 'מתוקן')).planId).toBeTruthy(); // that very day can still be corrected
    });
  });
});
