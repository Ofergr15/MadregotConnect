// 20:00 and the plans or the deliveries can't be read: the reminder says so, so the tick tries again, and whoever
// should hear about tomorrow hears once.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));

const { sendEveningWatchReminders } = await import('@/lib/watch/evening-reminder');
const { missingForAthletes } = await import('@/lib/watch/missing');

/** Every read of this table answers an error, until the returned function is called. */
const down = (table: string) => {
  const from = w.client.from;
  w.client.from = ((t: string) => {
    const q = from.call(w.client, t) as Record<string, unknown>;
    if (t !== table) return q;
    const fail = { data: null, error: { message: 'timeout' } };
    return Object.assign(q, { then: (ok: (x: unknown) => unknown) => Promise.resolve(fail).then(ok), maybeSingle: async () => fail });
  }) as never;
  return () => { w.client.from = from; };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); notify.mockReset();
  w.runner('a', { is_academy: true, garmin_auth: null }); // no watch: the coach's week waits for it
  w.plan('a', [4], 'אישי');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([['athletes'], ['weekly_plans'], ['workout_deliveries']])('%s not read: nobody is told and it is an error; the next run tells them once', async (table) => {
  const up = down(table);
  await expect(sendEveningWatchReminders(w.client as never, NOW)).rejects.toThrow();
  expect(notify).not.toHaveBeenCalled();
  up();
  expect(await sendEveningWatchReminders(w.client as never, NOW)).toBe(1);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("only the club's week can't be read: the evening is not done, or no club runner hears", async () => {
  w.runner('b', { garmin_auth: null });
  w.plan(null, [4], 'מועדון', { status: 'draft' });
  down('activity_plan_matches');
  await expect(sendEveningWatchReminders(w.client as never, NOW)).rejects.toThrow();
  expect(notify).not.toHaveBeenCalled();
});

it('the other readers of "missing" still answer, and call nothing missing', async () => {
  down('weekly_plans');
  expect((await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).get('a')).toMatchObject({ missing: [] });
});

it('the tick marks the evening as done only after the reminder answered', () => {
  const src = readFileSync('src/app/api/cron/tick/route.ts', 'utf8');
  expect(src).toMatch(/const n = await sendEveningWatchReminders\(supabase, now\);\s*await markFired\(tag, n\);/);
  expect(src).toMatch(/cron\.fail\('evening watch reminder', err\)/);
});
