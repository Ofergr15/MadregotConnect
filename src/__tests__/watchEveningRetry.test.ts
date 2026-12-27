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

it('taken once, after the reads and before the first push; another run has it: nobody is told', async () => {
  const claim = vi.fn(async () => false);
  expect(await sendEveningWatchReminders(w.client as never, NOW, claim)).toBeNull();
  expect(claim).toHaveBeenCalledTimes(1);
  expect(notify).not.toHaveBeenCalled();
  const up = down('weekly_plans');
  await expect(sendEveningWatchReminders(w.client as never, NOW, claim)).rejects.toThrow();
  expect(claim).toHaveBeenCalledTimes(1); // a failed read takes nothing
  up();
  expect(await sendEveningWatchReminders(w.client as never, NOW, async () => { expect(notify).not.toHaveBeenCalled(); return true; })).toBe(1);
});

it('the tick lets the reminder take the evening, and marks only what it took', () => {
  const src = readFileSync('src/app/api/cron/tick/route.ts', 'utf8');
  expect(src).toMatch(/const n = await sendEveningWatchReminders\(supabase, now, \(\) => claimFired\(tag\)\);\s*if \(n !== null\) \{ await markFired\(tag, n\);/);
  expect(src).toMatch(/cron\.fail\('evening watch reminder', err\)/);
});

it('one runner\'s week by hand that nobody can tell apart is not known for them alone: the others hear', async () => {
  w.runner('b', { garmin_auth: null });
  w.plan(null, [4], 'טיוטה', { status: 'draft' });
  w.plan('b', [4], 'טיוטה', { status: 'draft' }, { manual: true }); // names no day, and its only day is the draft's
  const all = await missingForAthletes(w.tables.athletes as never, WEEK, dateOf(3), w.client as never, { orThrow: true });
  expect(all.get('a')).toMatchObject({ missing: [dateOf(4)], reason: 'disconnected' });
  expect(all.get('b')).toMatchObject({ expected: [], missing: [] });
  expect(await sendEveningWatchReminders(w.client as never, NOW)).toBe(1);
  expect(notify.mock.calls.map(([m]) => m.athleteId)).toEqual(['a']);
});

it('beside such a week, a read that failed is still an error for everybody', async () => {
  w.runner('b', { garmin_auth: null }); w.runner('c', { garmin_auth: null });
  w.plan(null, [4], 'טיוטה', { status: 'draft' });
  w.plan('b', [4], 'טיוטה', { status: 'draft' }, { manual: true });
  w.plan('c', [4], 'מרוץ', { status: 'draft' }, { manual: true, personalDays: [4] });
  const up = down('weekly_plan_versions'); // whether the club's draft was sent before
  await expect(sendEveningWatchReminders(w.client as never, NOW)).rejects.toThrow();
  expect(notify).not.toHaveBeenCalled();
  up();
  expect(await sendEveningWatchReminders(w.client as never, NOW)).toBe(2);
});
