// The coach's day plan says that staff wrote a race for the trainee on that day (R77-01). The real reads, on an
// in-memory database; synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let mayOpen: string[] | null;
let refused: Response | null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  requireTraineeAccess: async () => (refused ? { denied: refused } : { denied: null, caller: { athleteId: 'coach' }, pair: { name: 'א' } }),
  visibleTraineeIds: async () => (mayOpen ? new Set(mayOpen) : null),
}));

const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { GET } = await import('@/app/api/academy/day-plan/route');

const FRI = dateOf(5);
const ask = async (day = 5, id = 'a') => {
  const res = await GET(new Request(`http://x/api/academy/day-plan?athleteId=${id}&date=${dateOf(day)}`));
  return { status: res.status, body: await res.json(), };
};
const writeRace = (id: string, name = 'מרוץ') => savePersonalWorkout(w.client as never, id, FRI, w.workout(5, name) as never);
/** As the SQL function writes it: the days are not named and have no key. */
const bySql = (id: string, days: Array<[number, string]>) => w.plan(id, [], '', { status: 'draft' }, { manual: true, workouts: days.map(([d, n]) => ({ ...w.workout(d, n), workoutKey: undefined })) });
const stored = () => JSON.stringify(w.tables.weekly_plans);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); mayOpen = ['a', 'b']; refused = null;
  for (const id of ['a', 'b', 'c']) w.runner(id, { is_academy: true, status: 'active' });
  w.plan(null, [2, 4, 5, 6], 'מועדון');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('GET /api/academy/day-plan: a race that staff wrote', () => {
  it('is named on its own day, beside the academy week, and nothing is written', async () => {
    w.plan('a', [4, 5], 'אישי');
    await writeRace('a');
    const before = stored();
    const { status, body } = await ask();
    expect(status).toBe(200);
    expect(body.trainee.race).toEqual({ name: 'מרוץ' });
    expect(body.trainee).not.toHaveProperty('raceUnknown');
    // The day itself is the academy week's, as before.
    expect(body.existing.map((x: { name: string }) => x.name)).toEqual(['אישי']);
    expect(stored()).toBe(before);
  });

  it('is not on the club\'s days that the same row holds, and with no race the answer is null', async () => {
    await writeRace('a');
    expect((await ask(4)).body.trainee.race).toBeNull();
    expect((await ask(5, 'b')).body.trainee.race).toBeNull();
    expect((await ask(4)).body.trainee).not.toHaveProperty('raceUnknown');
  });

  it('for the others in the answer too, and nothing about a trainee this coach may not open', async () => {
    await writeRace('b', 'מרוץ של ב'); await writeRace('c', 'מרוץ של ג');
    const { body } = await ask();
    expect(body.others.map((o: { id: string; race: unknown }) => [o.id, o.race])).toEqual([['b', { name: 'מרוץ של ב' }]]);
    expect(JSON.stringify(body)).not.toContain('מרוץ של ג');
  });

  it('refused as before, with no word about a race', async () => {
    await writeRace('a');
    refused = Response.json({ error: 'forbidden' }, { status: 403 });
    expect(await ask()).toEqual({ status: 403, body: { error: 'forbidden' } });
  });

  it('a week that does not name its days: the club\'s own day is no race, another one is not known, an empty one is none', async () => {
    const club = (w.tables.weekly_plans.find((p) => !p.athlete_id)!.parsed_workouts as { workouts: Array<{ dayOfWeek: number }> }).workouts;
    w.plan('a', [], '', { status: 'draft' }, { manual: true, workouts: [...club.filter((x) => x.dayOfWeek !== 5), { ...w.workout(5, 'אולי מרוץ'), workoutKey: undefined }] });
    expect((await ask(4)).body.trainee).toMatchObject({ race: null });
    expect((await ask(4)).body.trainee).not.toHaveProperty('raceUnknown');
    const fri = (await ask(5)).body.trainee;
    expect(fri).toMatchObject({ race: null, raceUnknown: true });
    expect((await ask(1)).body.trainee).not.toHaveProperty('raceUnknown');
  });

  it('two such rows: the one that names the day answers', async () => {
    bySql('a', [[5, 'ישן']]);
    w.plan('a', [], '', { status: 'draft' }, { manual: true, personalDays: [5], workouts: [w.workout(5, 'מרוץ')] });
    expect((await ask()).body.trainee).toMatchObject({ race: { name: 'מרוץ' } });
    expect((await ask()).body.trainee).not.toHaveProperty('raceUnknown');
  });

  it('a day written by hand with nothing to run is no race', async () => {
    w.plan('a', [], '', { status: 'draft' }, { manual: true, personalDays: [5], workouts: [{ ...w.workout(5, 'מנוחה'), steps: [] }] });
    expect((await ask()).body.trainee.race).toBeNull();
  });

  it('the weeks could not be read: an error, never "no race"', async () => {
    await writeRace('a');
    const from = w.client.from.bind(w.client);
    vi.spyOn(w.client, 'from').mockImplementation(((t: string) => {
      if (t !== 'weekly_plans') return from(t);
      const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014' } }).then(ok) };
      for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit']) q[m] = () => q;
      return q;
    }) as never);
    const { status, body } = await ask();
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('trainee');
  });
});
