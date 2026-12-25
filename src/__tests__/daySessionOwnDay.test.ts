// A one-day session skips a runner whose own plan covers that day. They did not get it, so they are
// not told to sync the watch, and the coach's push does not count them as sent.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notifyAthlete = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete, notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
const { startDaySessionSend, watchStatus } = await import('@/lib/day-session/watch');

// Wednesday 21:00 in Israel: a session for tomorrow has missed the 20:00 reminder.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T19:00:00Z') }); w = watchWorld(); notifyAthlete.mockClear(); w.runner('a', { is_academy: true }); });
afterEach(() => vi.useRealTimers());

const send = async (ids = w.tables.athletes.map((a) => a.id as string)) => {
  notifyAthlete.mockClear();
  const s = await startDaySessionSend({ date: dateOf(4), title: 'x', steps: w.workout(4, 'x').steps } as never, ids, 'coach');
  await s.work;
  const calls = notifyAthlete.mock.calls.map(([n]) => n as { athleteId: string; kind: string; copy: (l: string) => { title: string; body: string } });
  return { synced: calls.filter((n) => n.kind === 'watch_sync').map((n) => n.athleteId), coach: calls.find((n) => n.kind === 'day_session_watch')?.copy('he') };
};

it('who keeps their own workout that day is not told to sync, and is counted apart', async () => {
  w.runner('b');
  w.delivery('a', w.plan('a', [4], 'אישי'), 4);
  const { synced, coach } = await send();
  expect(onAccount()).toHaveLength(2); // the own workout of one, the session of the other
  expect(synced).toEqual(['b']);
  expect(coach).toEqual({ title: 'נשלח ל־Garmin אצל 1 מתוך 1', body: 'תוכנית אישית ליום הזה נשארה אצל 1' });
});

it('nobody left to send to: the coach reads that it was not sent, never "everyone"', async () => {
  w.delivery('a', w.plan('a', [4], 'אישי'), 4);
  const { synced, coach } = await send();
  expect(synced).toEqual([]);
  expect(coach).toEqual({ title: 'האימון לא נשלח ל־Garmin', body: 'תוכנית אישית ליום הזה נשארה אצל 1' });
});

it('a real failure is still a miss, next to who kept their own plan', async () => {
  w.runner('b');
  w.delivery('a', w.plan('a', [4], 'אישי'), 4);
  garmin.fail = 'boom';
  const { synced, coach } = await send();
  expect(synced).toEqual([]);
  expect(coach?.title).toBe('נשלח ל־Garmin אצל 0 מתוך 1');
  expect(coach?.body).toMatch(/^1 לא קיבלו.*תוכנית אישית ליום הזה נשארה אצל 1$/);
});

it('with nobody on a plan of their own, as before', async () => {
  const { synced, coach } = await send();
  expect(synced).toEqual(['a']);
  expect(coach?.body).toMatch(/של כולם/);
});

it("a runner whose own week can't be read counts as failed, and sending again to who failed leaves the others alone", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w.runner('b'); w.runner('c');
  // Only the read of b's own week answers an error.
  let down = true;
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, unknown>;
    if (t !== 'weekly_plans') return q;
    const within = (q.in as (c: string, v: unknown[]) => object).bind(q);
    q.in = (c: string, v: unknown[]) => {
      const r = within(c, v);
      return down && c === 'athlete_id' && v.length === 1 && v[0] === 'b'
        ? Object.assign(r, { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) }) : r;
    };
    return q;
  }) as never;
  const states = async () => { const s = await watchStatus(dateOf(4)); return { counts: s.counts, ...Object.fromEntries(s.runners.map((r) => [r.athleteId, r.state])) }; };

  const first = await send();
  // The coach's message, the screen's numbers and the runner's own line all say it.
  expect(first.coach?.title).toBe('נשלח ל־Garmin אצל 2 מתוך 3');
  expect(first.coach?.body).toMatch(/^1 לא קיבלו/);
  expect(first.synced.sort()).toEqual(['a', 'c']);
  expect(await states()).toEqual({ counts: { ok: 2, waiting: 0, failed: 1, onTheWay: 0, total: 3 }, a: 'ok', b: 'failed', c: 'ok' });
  const had = [...garmin.account.keys()];
  expect(had).toHaveLength(2);

  // What the screen's "send again" sends: whoever failed (i18nSweep3 presses the button).
  down = false;
  const failed = (await watchStatus(dateOf(4))).runners.filter((r) => r.state === 'failed').map((r) => r.athleteId);
  const again = await send(failed);
  expect(again.coach?.title).toBe('נשלח ל־Garmin אצל 1 מתוך 1');
  expect(again.synced).toEqual(['b']);
  expect(await states()).toMatchObject({ counts: { ok: 3, failed: 0, total: 3 } });
  // The same two workouts as before, and one new: nobody was sent it twice.
  expect([...garmin.account.keys()].slice(0, 2)).toEqual(had);
  expect([garmin.account.size, garmin.creates]).toEqual([3, 3]);
});
