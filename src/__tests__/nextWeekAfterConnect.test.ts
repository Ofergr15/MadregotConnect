// R122-01: next week was published while the runner's Garmin was off. After a connection it goes to the watch too, by the
// rules this week goes by, and once. The real sender on an in-memory Garmin (helpers/watch-world).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const later = vi.hoisted(() => ({ jobs: [] as Array<(() => unknown) | Promise<unknown>> }));
vi.mock('next/server', async (o) => ({ ...(await o<object>()), after: (f: (() => unknown) | Promise<unknown>) => { later.jobs.push(f); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));

const { resendAfterConnect } = await import('@/lib/watch/after-connect');
const { clearYouthCache } = await import('@/lib/youth/world');
const NEXT = { week_start_date: '2026-12-27' };
/** What was left for after the answer: a function to run, or work that already runs (lib/watch/plan-diff). */
const afterAnswer = async () => { for (const job of later.jobs.splice(0)) await (typeof job === 'function' ? job() : job); };
/** The connection, and what it left for after the answer. */
const connect = async () => {
  const sent = await resendAfterConnect('a');
  await afterAnswer();
  return sent;
};
const trainee = (o: object = {}) => w.runner('a', { is_academy: true, group_id: null, ...o });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); later.jobs = []; clearYouthCache();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('next week, after a connection', () => {
  it('published to them: it goes, after this week, and the answer counts this week alone', async () => {
    w.plan(trainee(), [1, 4], 'השבוע');
    w.plan('a', [0, 3], 'הבא', NEXT);
    expect(await resendAfterConnect('a')).toBe(1);
    expect(onAccount()).toEqual(['2026-12-24 השבוע']); // Monday has passed
    await afterAnswer();
    expect(onAccount()).toEqual(['2026-12-24 השבוע', '2026-12-27 הבא', '2026-12-30 הבא']);
  });

  it('nothing waits this week: next week goes all the same', async () => {
    w.plan(trainee(), [0, 3], 'הבא', NEXT);
    expect(await connect()).toBe(0);
    expect(onAccount()).toEqual(['2026-12-27 הבא', '2026-12-30 הבא']);
  });

  it('connecting twice sends once, one after the other and both at once', async () => {
    w.plan(trainee(), [0, 3], 'הבא', NEXT);
    await connect(); await connect();
    expect(garmin.creates).toBe(2);
    w.tables.workout_deliveries.length = 0; garmin.account.clear(); garmin.creates = 0;
    await Promise.all([connect(), connect()]);
    expect(onAccount()).toEqual(['2026-12-27 הבא', '2026-12-30 הבא']);
    expect(garmin.creates).toBe(2);
  });

  it('a draft, a week of somebody else, a week after it, or one that could not be read: nothing goes', async () => {
    w.plan(trainee(), [0], 'טיוטה', { ...NEXT, status: 'draft' });
    w.plan('b', [1], 'של אחר', NEXT);
    w.plan('a', [1], 'בעוד שבועיים', { week_start_date: '2027-01-03' });
    await connect();
    expect(onAccount()).toEqual([]);
    w.plan('a', [0], 'הבא', NEXT);
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => (t === 'workout_deliveries' ? new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014' } }).then(ok) : function self() { return w.client.from(t); }) }) : from(t))) as never;
    await connect();
    expect(onAccount()).toEqual([]);
  });

  it("the club's: only once it went to the watches, and never to a youth or a trainee with no pack", async () => {
    const club = w.plan(null, [1], 'מועדון', NEXT);
    w.runner('a');
    await connect();
    expect(onAccount()).toEqual([]);
    w.delivery('someone', club, 8, { garmin_workout_id: null }); // Monday of next week
    w.tables.workout_deliveries[0].workout_date = '2026-12-28';
    for (const o of [{ is_youth: true }, { is_academy: true, group_id: null }]) {
      w.tables.athletes.length = 0; clearYouthCache(); w.runner('a', o);
      await connect();
      expect(onAccount()).toEqual([]);
    }
    w.tables.athletes.length = 0; clearYouthCache(); w.runner('a');
    await connect();
    expect(onAccount()).toEqual(['2026-12-28 מועדון']);
  });

  it('on Saturday evening this week is already the one that starts tomorrow: it goes once, and no week after it', async () => {
    vi.setSystemTime(new Date('2026-12-26T19:00:00Z'));
    w.plan(trainee(), [0], 'הבא', NEXT);
    w.plan('a', [0], 'בעוד שבועיים', { week_start_date: '2027-01-03' });
    expect(await connect()).toBe(1);
    expect(onAccount()).toEqual(['2026-12-27 הבא']);
    expect(garmin.creates).toBe(1);
  });

  it('connected a moment before the week turns, sent after it: next week still goes', async () => {
    vi.setSystemTime(new Date('2026-12-26T17:59:00Z')); // Saturday 19:59 in Israel
    w.plan(trainee(), [0], 'הבא', NEXT);
    expect(await resendAfterConnect('a')).toBe(0);
    vi.setSystemTime(new Date('2026-12-26T18:01:00Z'));
    await afterAnswer();
    expect(onAccount()).toEqual(['2026-12-27 הבא']);
  });
});
