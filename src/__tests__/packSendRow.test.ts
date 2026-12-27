// A library workout sent to the whole pack stands beside the day's own workout. It never answers for it: a club workout
// that did not reach the watch is still missing, and a reconnect still sends it. The real readers and senders, on a
// Garmin account in memory. The other readers: coachAlerts, academyDispatchRoster, packMoveTruth, morningReminderServer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/encryption', () => ({ encrypt: (o: object) => JSON.stringify(o), decrypt: (s: string) => JSON.parse(s) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { isPackKey, isPartOf, notPackSend, packPartKey, packSendKey } = await import('@/lib/watch/pack-row');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { accountConnected } = await import('@/lib/garmin/account-change');
const { EARLIER_ACCOUNT } = await import('@/lib/garmin/earlier-account');
const { GET: myWatch } = await import('@/app/api/my-watch/route');

const THU = dateOf(4);
const PACK = packSendKey('lib-1', THU);
let club: string;
const me = () => w.tables.athletes.find((a) => a.id === 'a')!;
const missing = async () => (await missingForAthletes([me() as never], WEEK, dateOf(3), w.client as never, { orThrow: true })).get('a')!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
  w = watchWorld(); w.runner('a'); w.runner('b');
  club = w.plan(null, [4], 'club');
  w.delivery('b', club, 4); // the club's week went to the watches
  garmin.account.clear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('the rule: by its key alone, and a part belongs to its own workout and date only', () => {
  expect([PACK, packPartKey(PACK, 'day-4-part-1-single')].every(isPackKey)).toBe(true);
  for (const workout_key of ['day-4-part-1-single', `day:${THU}`, 'idx-4-0', '', null, undefined]) expect(notPackSend({ workout_key })).toBe(true);
  expect(isPartOf(PACK, { workout_key: packPartKey(PACK, 'x') })).toBe(true);
  expect(isPartOf(PACK, { workout_key: packPartKey(packSendKey('lib-2', THU), 'x') })).toBe(false);
});

describe('the pack got a library workout on Thursday, and the club\'s Thursday did not arrive', () => {
  beforeEach(() => { w.delivery('a', null, 4, { workout_key: PACK }); });

  it('it is still missing, for the reason it was', async () => {
    expect(await missing()).toMatchObject({ expected: [THU], missing: [THU], reason: 'not_sent' });
  });
  it('a pack send that never finished is not "the club\'s was tried"', async () => {
    w.tables.workout_deliveries.at(-1)!.status = 'pending';
    expect(await missing()).toMatchObject({ missing: [THU], reason: 'not_sent' });
  });
  it('my-watch: Thursday is not on the watch', async () => {
    const body = await (await myWatch(new Request('http://x/api/my-watch'))).json();
    expect(body).toMatchObject({ onWatch: [], days: {}, missing: { missing: [THU] } });
  });
  it('a reconnect sends the club\'s, and the pack\'s stays beside it', async () => {
    expect(await sendWaitingAfterReconnect('a')).toBe(1);
    expect(onAccount()).toEqual([`${THU} club`, `${THU} קודם`]);
    expect(await missing()).toMatchObject({ missing: [] });
  });
  it('another Garmin account: the pack\'s row says it is on the earlier one, as any other', async () => {
    w.tables.feature_enablements.push({ feature: 'garmin_account_change', scope_type: 'club', scope_id: '*', enabled: true });
    const token = (id: string) => ({ oauth2: { access_token: `h.${Buffer.from(JSON.stringify({ garmin_guid: id })).toString('base64url')}.s` } });
    await accountConnected(w.client as never, 'a', 'the-account-before', token('another'));
    expect(w.tables.workout_deliveries.at(-1)).toMatchObject({ workout_key: PACK, status: 'failed', error_message: EARLIER_ACCOUNT });
    expect(await missing()).toMatchObject({ missing: [THU], reason: 'not_sent' });
  });
});

it('the club\'s Thursday did arrive: nothing is missing, with the pack\'s beside it or without', async () => {
  w.delivery('a', club, 4);
  expect((await missing()).missing).toEqual([]);
  w.delivery('a', null, 4, { workout_key: PACK });
  expect((await missing()).missing).toEqual([]);
});
