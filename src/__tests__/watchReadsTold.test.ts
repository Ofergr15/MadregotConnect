// What a runner is told about their watch when a read fails: an error, never a fact nobody read. And when it is not
// known whose week is theirs, nothing goes out. Synthetic people, no Garmin.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }), authError: () => new Response(null, { status: 401 }) }));

const { GET, POST } = await import('@/app/api/my-watch/route');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { sendEveningWatchReminders } = await import('@/lib/watch/evening-reminder');
const { clearYouthCache } = await import('@/lib/youth/world');

/** Reads of `table` narrowed by `col` with `by` answer an error. */
function fails(table: string, col: string, by: string) {
  const from = w.client.from.bind(w.client);
  const answer = { data: null, error: { code: '57014', message: 'timeout' } };
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, (...a: unknown[]) => unknown>;
    if (t !== table) return q;
    const real = q[by].bind(q);
    q[by] = (c, v) => {
      const r = real(c, v);
      if (c === col) Object.assign(q, { then: (ok: (x: unknown) => unknown) => Promise.resolve(answer).then(ok), maybeSingle: async () => answer });
      return r;
    };
    return q;
  }) as never;
}
const get = () => GET(new Request('http://x'));
const post = () => POST(new Request('http://x', { method: 'POST', body: '{}' }));
const runner = () => w.tables.athletes[0] as Record<string, unknown>;

const RUNNER = ['athletes', 'id', 'eq'] as const;
const OWN_WEEKS = ['weekly_plans', 'athlete_id', 'eq'] as const;
const CLUB_WEEK = ['weekly_plans', 'athlete_id', 'is'] as const;
const YOUTH = ['athletes', 'is_youth', 'eq'] as const;
const PHONES = ['athlete_devices', 'athlete_id', 'in'] as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); notify.mockReset(); clearYouthCache();
  w.runner('a');
  w.plan(null, [4, 5], 'מועדון');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); clearYouthCache(); });

describe('GET /api/my-watch', () => {
  it('answers when everything was read', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ garminConnected: true, hasPlan: true });
  });

  it.each([
    ['the runner', RUNNER],
    ['their own weeks', OWN_WEEKS],
    ["the club's week", CLUB_WEEK],
    ['what was delivered', ['workout_deliveries', 'athlete_id', 'eq']],
    ['what was delivered, for "missing"', ['workout_deliveries', 'athlete_id', 'in']],
    ['whether the week went out', ['workout_deliveries', 'plan_id', 'eq']],
    ['their rest days', ['weekly_plans', 'status', 'in']],
    ['who is a youth', YOUTH],
  ] as const)('%s not read: an error', async (_, at) => {
    fails(...(at as [string, string, string]));
    expect((await get()).status).toBe(500);
  });

  it('a one-day session that may have been taken back is not called missing', async () => {
    w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}:0`, status: 'failed', garmin_workout_id: null });
    fails('day_sessions', 'session_date', 'in');
    expect((await get()).status).toBe(500);
  });

  it('an iPhone runner whose phone was not read is not told "Garmin is not connected"', async () => {
    runner().garmin_auth = null;
    fails(...PHONES);
    expect((await get()).status).toBe(500);
  });
});

describe('POST /api/my-watch', () => {
  const refused = async () => {
    const r = await post();
    expect(r.status).toBe(502); // the apps say "failed" with these words; a 500 reads as "maybe on its way"
    expect((await r.json()).error).toMatch(/[א-ת]/);
    expect(onAccount()).toEqual([]);
  };

  it("sends the runner's own week when it was read", async () => {
    w.plan('a', [4], 'שלי', {}, { manual: true });
    expect((await post()).status).toBe(200);
    expect(onAccount().length).toBeGreaterThan(0);
  });
  it.each([['the runner', RUNNER], ['their own weeks', OWN_WEEKS], ["the club's week", CLUB_WEEK]] as const)('%s not read: refused, nothing goes out', async (name, at) => {
    if (name === 'their own weeks') w.plan('a', [4], 'שלי', {}, { manual: true });
    fails(...(at as [string, string, string]));
    await refused();
  });
  it("who is a youth not read: the club's week does not go to a youth's watch", async () => {
    runner().is_youth = true;
    fails(...YOUTH);
    await refused();
    expect(await resendOwnDay('a', dateOf(4))).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(onAccount()).toEqual([]);
  });
  it("an academy trainee's own week does not wait for the youth list", async () => {
    runner().is_academy = true;
    w.plan('a', [4], 'אישי');
    fails(...YOUTH);
    expect((await post()).status).toBe(200);
    expect(onAccount()).toEqual([expect.stringContaining(dateOf(4))]);
  });
  it('the phone of an iPhone runner not read: refused, not "Garmin is not connected"', async () => {
    runner().garmin_auth = null;
    fails(...PHONES);
    await refused();
  });
});

describe('the 20:00 reminder', () => {
  it.each([['whose watch is an iPhone', PHONES], ['who is a youth', YOUTH]] as const)('%s not read: nobody is told anything, and the next run tells them', async (_, at) => {
    runner().garmin_auth = null;
    w.delivery('b', w.tables.weekly_plans[0].id as string, 4);
    const from = w.client.from;
    fails(...(at as [string, string, string]));
    await expect(sendEveningWatchReminders(w.client as never, NOW)).rejects.toThrow();
    expect(notify).not.toHaveBeenCalled();
    w.client.from = from;
    expect(await sendEveningWatchReminders(w.client as never, NOW)).toBe(1);
  });
});
