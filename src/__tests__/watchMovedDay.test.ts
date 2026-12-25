// A coach puts one runner's Thursday session on Friday. It keeps its Thursday key: Thursday is not
// missing and nobody "refused" it, and GET my-watch marks Friday, so that it is not called a leftover.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }) }));

const { missingForAthletes } = await import('@/lib/watch/missing');
const { GET } = await import('@/app/api/my-watch/route');

const missing = async () => (await missingForAthletes([w.tables.athletes.find((a) => a.id === 'a')! as never], WEEK, dateOf(3), w.client as never)).get('a')!;
const KEY = (d: number) => ({ workout_key: `day-${d}-part-1-single` });

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); });
afterEach(() => vi.useRealTimers());

describe('a session on another day for one runner', () => {
  it('its own day is not missing', async () => {
    const id = w.plan(null, [4], 'מועדון');
    w.delivery('a', id, 5, KEY(4));
    expect(await missing()).toMatchObject({ expected: [dateOf(4)], missing: [], reason: null });
  });

  it('two that changed places are both there', async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    w.delivery('a', id, 5, KEY(4)); w.delivery('a', id, 4, KEY(5));
    expect((await missing()).missing).toEqual([]);
  });

  it.each([['a trainee', true, {}], ['a week written by hand', false, { manual: true }]])('%s: moved onto another training day of their own week, the day it left is not missing', async (_who, is_academy, blob) => {
    Object.assign(w.tables.athletes[0], { is_academy });
    w.runner('b'); w.delivery('b', w.plan(null, [6], 'מועדון'), 6);
    const id = w.plan('a', [4, 5], 'אישי', {}, blob);
    w.delivery('a', id, 5, KEY(4)); w.delivery('a', id, 5);
    expect(await missing()).toMatchObject({ expected: [dateOf(4), dateOf(5)], missing: [], reason: null });
  });

  it('another day of the plan that did not go is still missing', async () => {
    const id = w.plan(null, [4, 5, 6], 'מועדון');
    w.delivery('a', id, 5, KEY(4));
    expect((await missing()).missing).toEqual([dateOf(6)]);
  });

  it('one that failed, or is not of a plan, does not stand for its day', async () => {
    const id = w.plan(null, [4], 'מועדון');
    w.runner('b'); w.delivery('b', id, 4);
    w.delivery('a', id, 5, { ...KEY(4), status: 'failed', garmin_workout_id: null });
    w.delivery('a', null, 5, KEY(4));
    expect((await missing()).missing).toEqual([dateOf(4)]);
  });

  describe('two sessions on one day, and one of them moved and arrived', () => {
    const TWO = (n: number) => ({ workout_key: `day-4-part-${n}-single` });
    const NOT = { status: 'failed', garmin_workout_id: null };
    const moved = () => { const id = w.plan(null, [4], 'מועדון'); w.delivery('a', id, 5, TWO(1)); return id; };

    it.each(['failed', 'pending'])('the other one is %s: the day is missing', async (status) => {
      const id = moved(); w.delivery('a', id, 4, { ...TWO(2), ...NOT, status });
      expect(await missing()).toMatchObject({ missing: [dateOf(4)], reason: 'failed' });
    });

    it('the other one arrived: nothing is missing, also with an old failed row of it', async () => {
      const id = moved(); w.delivery('a', id, 4, TWO(2)); w.delivery('a', id, 4, { ...TWO(2), ...NOT });
      expect((await missing()).missing).toEqual([]);
    });

    it('both moved: an old row that either left behind does not bring the day back', async () => {
      const id = moved(); w.delivery('a', id, 6, TWO(2));
      for (const n of [1, 2]) w.delivery('a', id, 4, { ...TWO(n), ...NOT });
      expect((await missing()).missing).toEqual([]);
    });

    it("an old failed row of the moved one itself, a row of another plan, and a send's own failure line do not either", async () => {
      vi.setSystemTime(new Date('2026-12-20T06:00:00Z'));
      const id = w.plan(null, [0], 'מועדון');
      w.delivery('a', id, 1, KEY(0));
      w.delivery('a', id, 0, { ...KEY(0), ...NOT });
      w.delivery('a', w.plan('b', [0], 'אחר'), 0, { ...TWO(2), ...NOT });
      w.delivery('a', id, 0, { workout_key: null, ...NOT });
      const all = await missingForAthletes([w.tables.athletes[0] as never], WEEK, WEEK, w.client as never);
      expect(all.get('a')).toMatchObject({ expected: [WEEK], missing: [] });
    });
  });

  it("the club's moved copy does not stand for a day of the trainee's own week", async () => {
    Object.assign(w.tables.athletes[0], { is_academy: true });
    const club = w.plan(null, [4], 'מועדון'); w.plan('a', [4], 'אישי');
    w.delivery('a', club, 5, KEY(4));
    expect((await missing()).missing).toEqual([dateOf(4)]);
  });

  it('GET my-watch marks the day it was put on, and only that day', async () => {
    const id = w.plan(null, [3, 4], 'מועדון');
    w.delivery('a', id, 3); w.delivery('a', id, 5, KEY(4));
    w.delivery('a', null, 6, { workout_key: `day:${dateOf(6)}` });
    const res = await GET(new Request('http://x/api/my-watch'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.missing).toMatchObject({ missing: [], reason: null });
    expect(body.days[dateOf(5)]).toMatchObject({ moved: true, movedFrom: dateOf(4) });
    for (const d of [3, 6]) for (const f of ['moved', 'movedFrom']) expect(body.days[dateOf(d)]).not.toHaveProperty(f);
  });

  it('two put on one day: the earliest of the days they left', async () => {
    const id = w.plan(null, [2, 4], 'מועדון');
    w.delivery('a', id, 5, KEY(4)); w.delivery('a', id, 5, KEY(2));
    const body = await (await GET(new Request('http://x/api/my-watch'))).json();
    expect(body.days[dateOf(5)]).toMatchObject({ moved: true, movedFrom: dateOf(2) });
  });
});
