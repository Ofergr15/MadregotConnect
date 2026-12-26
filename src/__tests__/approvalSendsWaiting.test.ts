// R131-01: a runner connected their watch while they waited, and the week went out before the approval. The two approve
// routes, the real reconnect send and an in-memory Garmin account: what waited goes once, after the answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let n = 0;
const h = vi.hoisted(() => ({ later: [] as Array<unknown>, youth: [] as string[] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: unknown) => { h.later.push(f); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), youthReaders: async () => new Set(h.youth), youthPlanReader: async (id: string) => h.youth.includes(id) }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { email: 'admin@example.com', athleteEmail: 'admin@example.com', athleteId: 'admin', canApprove: true } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/email', () => ({
  notifyUserApproved: async () => ({ ok: true }), notifyAdminUserApproved: async () => ({ ok: true }),
  notifyAcademyApproved: async () => ({ ok: true }), notifyRegistrationApproved: async () => ({ ok: true }),
}));
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async () => ({ released: false, on: false }) }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => null }));
vi.mock('@/lib/onboarding/approval-sync', () => ({ syncApprovedJoiner: async () => ({}) }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => 'none' }));
vi.mock('@/lib/groups/pack-history', () => ({ recordPackChange: async () => {} }));

const { POST: approveMember } = await import('@/app/api/admin/approve/route');
const { POST: approveRequest } = await import('@/app/api/admin/registrations/approve/route');

const me = () => `r${n}`;
const post = async (route: (r: never) => Promise<Response>, body: object) => {
  const res = await route(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never);
  return { status: res.status, body: await res.json() };
};
const byMember = () => post(approveMember as never, { athleteId: me() });
const byRequest = () => post(approveRequest as never, { id: 'req', groupId: 'g1' });
/** The answer is out: what `after` holds runs now, and what the send itself leaves for later (its record of the plan) too. */
const later = async () => { while (h.later.length) { const f = h.later.shift(); await (typeof f === 'function' ? f() : f); } };
/** Wednesday to Friday of the club's week; the clock is Wednesday noon. */
const WAITED = [3, 4, 5].map((d) => `${dateOf(d)} club`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.later.length = 0; h.youth = [];
  w = watchWorld(); n++;
  w.runner(me(), { approved: false, strava_auth: { t: 1 }, email: 'r@example.com', birth_date: '1990-01-01' });
  w.runner('member');
  w.tables.feature_enablements.push({ feature: 'watch_send_after_approval', scope_type: 'athlete', scope_id: me(), enabled: true });
  const club = w.plan(null, [1, 2, 3, 4, 5], 'club');
  w.tables.workout_deliveries.push({ id: 'sent', athlete_id: 'member', plan_id: club, workout_date: dateOf(1), workout_key: 'day-1-part-1-single', status: 'success', garmin_workout_id: null, created_at: '2026-12-20T00:00:00Z' });
  w.tables.signup_requests.push({ id: 'req', email: 'r@example.com', status: 'pending', athlete_id: me(), group_id: null });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each([['the member queue', byMember], ['the request queue', byRequest]])('approved in %s', (_n, approve) => {
  it('what waited goes to the watch after the answer, from today on', async () => {
    expect((await approve()).status).toBe(200);
    expect(onAccount()).toEqual([]);
    await later();
    expect(onAccount()).toEqual(WAITED);
  });

  it('twice, one after the other and at once: sent once', async () => {
    await Promise.all([approve(), approve()]);
    expect(h.later).toHaveLength(1);
    await later();
    await approve();
    expect(h.later).toHaveLength(0);
    expect(garmin.creates).toBe(3);
  });

  it('no Garmin: nothing', async () => {
    Object.assign(w.tables.athletes[0], { garmin_auth: null });
    expect((await approve()).status).toBe(200);
    await later();
    expect(garmin.creates).toBe(0);
  });

  it.each([
    ['Garmin refuses', () => { garmin.fail = '401 Unauthorized'; }],
    ['the database cannot be read any more', () => { w.client.from = () => { throw new Error('down'); }; }],
  ])('%s: the approval stands, and nothing is thrown', async (_c, breaks) => {
    const r = await approve();
    expect(r.status).toBe(200);
    breaks();
    await later();
    expect(onAccount()).toEqual([]);
    expect(w.tables.athletes[0].approved).toBe(true);
  });

  it('Garmin refuses: one line in the log, with nothing of what Garmin wrote', async () => {
    await approve();
    garmin.fail = '401 for r@example.com';
    await later();
    const lines = vi.mocked(console.error).mock.calls.filter(([m]) => String(m).startsWith('[watch/reconnect]'));
    expect(lines).toEqual([['[watch/reconnect] the week did not go:', 'refused or not read']]);
  });

  it("in the small hours: Israel's yesterday is over, and is not sent", async () => {
    vi.setSystemTime(new Date('2026-12-23T23:30:00Z')); // Thursday 01:30 in Israel
    await approve();
    await later();
    expect(onAccount()).toEqual(WAITED.slice(1));
  });

  it('somebody who was here before and has a workout of this week on the watch: nothing is sent, and it stays', async () => {
    const other = w.plan(null, [4], 'old', { week_start_date: '2026-12-13' });
    w.delivery(me(), other, 4);
    const before = onAccount();
    await approve();
    await later();
    expect(onAccount()).toEqual(before);
    expect(garmin.creates).toBe(0);
  });

  it.each([
    ['off for them', () => { w.tables.feature_enablements[0].enabled = false; }],
    ['on for somebody else only', () => { w.tables.feature_enablements[0].scope_id = 'member'; }],
    ['with no row at all', () => { w.tables.feature_enablements.length = 0; }],
  ])('the switch is %s: approved as before, and nothing is sent', async (_c, turn) => {
    turn();
    expect((await approve()).status).toBe(200);
    await later();
    expect(w.tables.athletes[0].approved).toBe(true);
    expect(garmin.creates).toBe(0);
  });

  it.each([
    ['under 21 by the mark', { is_youth: true }],
    ['under 21 by the birth date', { birth_date: '2005-12-24' }],
    ['no birth date on file', { birth_date: null }],
    ['a birth date that says nothing', { birth_date: 'x' }],
    ['injured', { availability: 'injured' }],
    ['on a break with no days', { availability: 'paused' }],
    ['on a break today', { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: dateOf(2), until: dateOf(5) }) }],
    ['a break that begins later this week', { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: dateOf(5), until: null }) }],
  ])('%s: approved, and nothing is sent', async (_c, is) => {
    Object.assign(w.tables.athletes[0], is);
    expect((await approve()).status).toBe(200);
    await later();
    expect(garmin.creates).toBe(0);
  });

  it.each([
    ['21 today', { birth_date: '2005-12-23' }],
    ['back from a break yesterday', { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: dateOf(0), until: dateOf(2) }) }],
  ])('%s: sent', async (_c, is) => {
    Object.assign(w.tables.athletes[0], is);
    await approve();
    await later();
    expect(onAccount()).toEqual(WAITED);
  });

  it.each([['pending', 0], ['success', 0], ['failed', 3]])('a day of this week that is %s, with no workout number: %i sent', async (status, sent) => {
    w.tables.workout_deliveries.push({ id: 'on-its-way', athlete_id: me(), plan_id: null, workout_date: dateOf(4), workout_key: 'day-4-part-1-single', status, garmin_workout_id: null, created_at: '2026-12-23T00:00:00Z' });
    await approve();
    await later();
    expect(garmin.creates).toBe(sent);
  });

  it('the week is still a draft, or was not sent to the club: nothing', async () => {
    w.tables.workout_deliveries.length = 0;
    await approve();
    await later();
    expect(garmin.creates).toBe(0);
  });

  it('the approval was taken back before the send: nothing', async () => {
    await approve();
    w.tables.athletes[0].approved = false;
    await later();
    expect(garmin.creates).toBe(0);
  });

  it.each(['feature_enablements', 'athletes', 'workout_deliveries', 'weekly_plans'])('%s cannot be read: the approval stands, and nothing is sent', async (table) => {
    expect((await approve()).status).toBe(200);
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => { if (t === table) throw new Error('down'); return from(t); }) as typeof w.client.from;
    await later();
    expect(garmin.creates).toBe(0);
    expect(w.tables.athletes[0].approved).toBe(true);
  });

  it('a youth gets none of the club week', async () => {
    h.youth = [me()];
    await approve();
    await later();
    expect(garmin.creates).toBe(0);
  });

  it("an academy trainee with no week of their own: the club's only when they are in a pack, as on a reconnect", async () => {
    Object.assign(w.tables.athletes[0], { is_academy: true, group_id: null });
    expect((await approve()).status).toBe(200); // the request queue puts them in a pack
    await later();
    expect(onAccount()).toEqual(approve === byRequest ? WAITED : []);
  });

  it('…and theirs when it was given to them and they are in a pack', async () => {
    Object.assign(w.tables.athletes[0], { is_academy: true, group_id: null });
    w.plan(me(), [2, 4], 'mine');
    expect((await approve()).status).toBe(200);
    await later();
    expect(onAccount()).toEqual(approve === byRequest ? [`${dateOf(4)} mine`] : []);
  });
});

it('in no pack by the time of the send: nothing', async () => {
  expect((await byMember()).status).toBe(200);
  w.tables.athletes[0].group_id = null;
  await later();
  expect(garmin.creates).toBe(0);
});

it('one runner approved in both queues at once: sent once', async () => {
  const [a, b] = await Promise.all([byMember(), byRequest()]);
  expect([a.status, b.status]).toEqual([200, 200]);
  expect(h.later).toHaveLength(1);
  await later();
  expect(onAccount()).toEqual(WAITED);
  expect(garmin.creates).toBe(3);
});

it('a request of somebody approved already: the pack is still written, and nothing is sent', async () => {
  Object.assign(w.tables.athletes[0], { approved: true, group_id: null });
  expect((await byRequest()).status).toBe(200);
  expect(w.tables.athletes[0]).toMatchObject({ approved: true, group_id: 'g1' });
  expect(h.later).toHaveLength(0);
});

it('an old request of somebody taken out of the club, with no way to sign in: nothing', async () => {
  Object.assign(w.tables.athletes[0], { status: 'removed', strava_auth: null });
  expect((await byRequest()).status).toBe(200);
  await later();
  expect(garmin.creates).toBe(0);
});

it('paused by staff, and let back by a link they have not opened: nothing', async () => {
  Object.assign(w.tables.athletes[0], { status: 'paused', strava_auth: null });
  w.tables.feature_enablements.push({ feature: 'pause_staff_only', scope_type: 'club', scope_id: '*', enabled: true });
  expect((await byRequest()).status).toBe(200);
  expect(w.tables.athletes[0]).toMatchObject({ approved: true, status: 'invited' });
  await later();
  expect(garmin.creates).toBe(0);
});

describe('next week, when it was sent to the club before the approval', () => {
  const NEXT = '2026-12-27';
  const nextWeek = (sent = true) => {
    const id = w.plan(null, [0, 2], 'next', { week_start_date: NEXT });
    if (sent) w.tables.workout_deliveries.push({ id: 'sent-next', athlete_id: 'member', plan_id: id, workout_date: NEXT, workout_key: 'day-0-part-1-single', status: 'success', garmin_workout_id: null, created_at: '2026-12-23T00:00:00Z' });
    return id;
  };
  const NEXT_DAYS = [`${NEXT} next`, '2026-12-29 next'];
  const go = async () => { expect((await byMember()).status).toBe(200); await later(); };

  it('goes too, after this week', async () => {
    nextWeek();
    await go();
    expect(onAccount()).toEqual([...WAITED, ...NEXT_DAYS]);
    expect([...garmin.account.values()].map((x) => x.name)).toEqual(['club', 'club', 'club', 'next', 'next']);
  });

  it('a break that begins next week: this week goes, and next week does not', async () => {
    nextWeek();
    Object.assign(w.tables.athletes[0], { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-29', until: null }) });
    await go();
    expect(onAccount()).toEqual(WAITED);
  });

  it('not while it was not sent to the club', async () => {
    nextWeek(false);
    await go();
    expect(onAccount()).toEqual(WAITED);
  });

  it.each([
    ['Saturday noon', '2026-12-26T10:00:00Z', NEXT_DAYS],
    ['Saturday evening', '2026-12-26T20:00:00Z', NEXT_DAYS],
    ['Sunday morning', '2026-12-27T05:00:00Z', NEXT_DAYS],
    ['Monday: Sunday is over', '2026-12-28T10:00:00Z', NEXT_DAYS.slice(1)],
  ])('approved on %s: each day once', async (_n, at, want) => {
    nextWeek();
    vi.setSystemTime(new Date(at));
    await go();
    expect(onAccount()).toEqual(want);
    expect(garmin.creates).toBe(want.length);
  });

  it.each([
    ['this week', 4, NEXT_DAYS], ['next week', 9, WAITED],
  ])('something of %s is on their watch: that week is left as it is, and the other one goes', async (_n, dow, goes) => {
    nextWeek();
    const old = w.plan(null, [dow % 7], 'old', { week_start_date: '2026-12-06' });
    w.delivery(me(), old, dow);
    const before = onAccount();
    await go();
    expect(onAccount()).toEqual([...before, ...goes].sort());
  });

  it('the week turned between the answer and the send: next week goes once, still behind its own check', async () => {
    const id = nextWeek();
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
    await byMember();
    vi.setSystemTime(new Date('2026-12-26T20:00:00Z'));
    w.delivery(me(), id, 7);
    const before = onAccount();
    await later();
    expect(onAccount()).toEqual(before);
  });
});
