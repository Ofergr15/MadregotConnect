// A trainee's own send and a reconnect on this package: the club runner as before, a week that was sent and then
// edited, a draft, and what the runner reads when a week could not be read. The order itself: watchOwnWeekOrder.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }), authError: () => new Response(null, { status: 401 }) }));

const { POST } = await import('@/app/api/my-watch/route');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { refusedBody } = await import('@/lib/watch/refused-words');
const press = async () => { const r = await POST(new Request('http://x', { method: 'POST' })); return { status: r.status, body: await r.json() }; };
const CLUB = [`${dateOf(4)} מועדון`, `${dateOf(5)} מועדון`];
const OWN = [`${dateOf(3)} אישי`, `${dateOf(4)} אישי`];
const version = (plan_id: string, state: string) => w.tables.weekly_plan_versions.push({ id: `v-${state}`, plan_id, state, week_start: WEEK, athlete_id: 'a', published_at: '2026-12-19T00:00:00Z', source: null });
/** Reads of the runner's own weeks answer an error. The club's week is read with `.is`. */
const ownWeeksFail = () => {
  const from = w.client.from.bind(w.client);
  const down = { data: null, error: { message: 'timeout' } };
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, (...a: unknown[]) => unknown>;
    if (t === 'weekly_plans') for (const k of ['eq', 'in']) {
      const real = q[k].bind(q);
      q[k] = (c, v) => { const r = real(c, v); if (c === 'athlete_id') Object.assign(q, { then: (ok: (x: unknown) => unknown) => Promise.resolve(down).then(ok), maybeSingle: async () => down }); return r; };
    }
    return q;
  }) as never;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld();
  w.delivery('someone', w.plan(null, [4, 5], 'מועדון'), 5); // the club's week went out
  garmin.account.clear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each([['presses send', press], ['reconnects', () => sendWaitingAfterReconnect('a')]])('a runner who %s', (_n, act) => {
  it("only in the club: the club's week", async () => { w.runner('a'); await act(); expect(onAccount()).toEqual(CLUB); });
  it('in the academy and in a pack: the academy week', async () => {
    w.plan(w.runner('a', { is_academy: true }), [3, 4], 'אישי');
    await act();
    expect(onAccount()).toEqual(OWN);
  });
  it('in both, with no academy week, or a draft nobody sent: the draft never goes, the club week does', async () => {
    w.runner('a', { is_academy: true });
    await act();
    expect(onAccount()).toEqual(CLUB);
    garmin.account.clear(); w.tables.workout_deliveries.splice(1);
    w.plan('a', [3, 4], 'טיוטה', { status: 'draft' });
    await act();
    expect(onAccount()).toEqual(CLUB);
  });
  it('in both, an academy week that was sent and is being edited again is still theirs', async () => {
    version(w.plan(w.runner('a', { is_academy: true }), [3, 4], 'אישי', { status: 'draft' }), 'published');
    await act();
    expect(onAccount()).toEqual(OWN);
  });
  it('in the academy only, with a draft: nothing goes', async () => {
    w.plan(w.runner('a', { is_academy: true, group_id: null }), [3, 4], 'טיוטה', { status: 'draft' });
    await act();
    expect(onAccount()).toEqual([]);
  });
  it('whose own weeks could not be read: nothing goes', async () => {
    w.plan(w.runner('a', { is_academy: true }), [3, 4], 'אישי');
    ownWeeksFail();
    await act();
    expect(onAccount()).toEqual([]);
  });
});

describe('what the runner is answered', () => {
  it('their weeks could not be read: a sentence, and the reason only as the code', async () => {
    w.plan(w.runner('a', { is_academy: true }), [3, 4], 'אישי');
    ownWeeksFail();
    const r = await press();
    expect(r).toMatchObject({ status: 502, body: { code: 'plan-not-read' } });
    expect(r.body.error).toMatch(/לא הצלחנו לקרוא את האימונים שלך/);
  });
  it('a dead Garmin link keeps the text the installed apps know it by, with the sentence beside it', () => {
    expect(refusedBody('No Garmin auth token')).toMatchObject({ error: 'No Garmin auth token', message: expect.stringMatching(/לחבר את השעון מחדש/) });
    expect(refusedBody('Request failed with status code 401').error).toContain('401');
    const ours = refusedBody('Request failed with status code 502');
    expect(ours.error).toMatch(/אפשר לנסות שוב/);
    expect(ours).not.toHaveProperty('message');
  });
  it('academy only, a draft: no plan', async () => {
    w.plan(w.runner('a', { is_academy: true, group_id: null }), [3], 'טיוטה', { status: 'draft' });
    expect(await press()).toEqual({ status: 409, body: { error: 'no-plan' } });
  });
});

describe('an earlier workout Garmin would not delete (S97)', () => {
  beforeEach(() => {
    w.delivery(w.runner('a'), w.tables.weekly_plans[0].id as string, 4);
    vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockRejectedValue(new Error('Garmin (500)'));
  });
  it('"send my week": still a 200 with the week, and the answer says it', async () => {
    const { status, body } = await press();
    expect(status).toBe(200);
    expect(body).toMatchObject({ oldStays: true, code: 'old-not-removed', message: expect.stringContaining('אולי עדיין בשעון'), oldDays: [dateOf(4)] });
    // The week's own `days` keeps its shape.
    expect(Object.keys(body.days)).toEqual([dateOf(4), dateOf(5)]);
  });
  it('"send again" for the day says it too', async () => {
    expect(await resendOwnDay('a', dateOf(4))).toMatchObject({ status: 'ok', left: { days: [dateOf(4)], arrived: true } });
  });
  it('a clean send adds nothing', async () => {
    vi.restoreAllMocks();
    expect((await press()).body).not.toHaveProperty('oldStays');
  });
});
