// Row 84: a runner with no pack and the club's week (switch `watch_week_needs_pack`). The real senders on a Garmin account in
// memory; synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }), authError: () => new Response(null, { status: 401 }) }));

const { GET, POST } = await import('@/app/api/my-watch/route');
const { POST: again } = await import('@/app/api/me/watch/resend/route');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { missingForAthletes } = await import('@/lib/watch/missing');

const ask = async (route: (r: Request) => Promise<Response>, body: object = {}) => {
  const r = await route(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const card = async () => (await GET(new Request('http://x'))).json();
const on = () => w.tables.feature_enablements.push({ feature: 'watch_week_needs_pack', scope_type: 'club', scope_id: '*', enabled: true });
const CLUB = [`${dateOf(4)} מועדון`, `${dateOf(5)} מועדון`];
const WORDS = 'כדי לקבל את האימונים של המועדון בשעון, צריך קודם לבחור דבוקה.';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  w.tables.feature_enablements.push({ feature: 'native_resend_workout', scope_type: 'club', scope_id: '*', enabled: true });
  w.delivery('someone', w.plan(null, [4, 5], 'מועדון'), 5); // the club's week went out
  garmin.account.clear();
});
afterEach(() => { vi.useRealTimers(); });

describe('off: as before', () => {
  it('no pack: the club week goes, by a send and by a reconnect', async () => {
    w.runner('a', { group_id: null });
    expect((await ask(POST)).status).toBe(200);
    expect(onAccount()).toEqual(CLUB);
    expect(await card()).not.toHaveProperty('choosePack');
    garmin.account.clear(); w.tables.workout_deliveries.splice(1);
    expect(await sendWaitingAfterReconnect('a')).toBe(2);
    expect(onAccount()).toEqual(CLUB);
  });
});

describe('on', () => {
  beforeEach(on);

  it('no pack: nothing goes by any door, and the answer asks to choose a pack', async () => {
    w.runner('a', { group_id: null });
    expect(await ask(POST)).toEqual({ status: 502, body: { error: WORDS, code: 'choose-pack' } });
    expect(await ask(again, { date: dateOf(4) })).toEqual({ status: 502, body: { error: WORDS, code: 'choose-pack' } });
    expect(await sendWaitingAfterReconnect('a')).toBe(0);
    expect(onAccount()).toEqual([]);
    expect(await card()).toMatchObject({ choosePack: true, missing: { missing: [] } });
  });

  it('what is there already stays, and nobody is reminded of the rest', async () => {
    w.runner('a', { group_id: null }); w.runner('b');
    w.delivery('a', w.tables.weekly_plans[0].id as string, 4);
    await ask(POST);
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`]);
    const m = await missingForAthletes([{ id: 'a', garmin_auth: {}, group_id: null }, { id: 'b', garmin_auth: {}, group_id: 'g1' }], WEEK, dateOf(3), w.client as never);
    expect([m.get('a')!.missing, m.get('b')!.missing]).toEqual([[], [dateOf(4), dateOf(5)]]);
  });

  it('once they have a pack, the week goes', async () => {
    w.runner('a', { group_id: null }); await ask(POST);
    w.tables.athletes[0].group_id = 'g3';
    expect((await ask(POST)).status).toBe(200);
    expect(onAccount()).toEqual(CLUB);
  });

  it('a week written for them goes without a pack', async () => {
    w.runner('a', { group_id: null, is_academy: true });
    w.plan('a', [4], 'אישי');
    expect((await ask(POST)).status).toBe(200);
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`]);
  });
});
