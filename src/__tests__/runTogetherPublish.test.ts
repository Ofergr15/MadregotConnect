import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * POST /api/runs/meetups took "today at 06:00" at six in the evening and told the pack about it; and the same
 * run sent again after a lost answer became a second run with a second push.
 */
const ID = 'a1b2c3d4-1111-4222-8333-444455556666';
let db: ReturnType<typeof createMemoryDb>;
let me = 'host';
const pushes: Array<{ athleteId: string }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: me, isStaff: false } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/youth/world', () => ({ isYouthCaller: async () => false }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string }) => { pushes.push(p); } }));
vi.mock('@/lib/runs/meetups-server', async (orig) => ({
  ...(await orig<object>()),
  rosterFull: async () => ({ people: new Map([['host', { id: 'host', name: 'H', avatarUrl: null, pack: null }]]), groupOf: new Map([['host', 'g1'], ['mate', 'g1']]) }),
}));
vi.mock('@/lib/runs/together-server', async (orig) => ({ ...(await orig<object>()), clubSpots: async () => [], hostStarts: async () => [] }));

vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), callerVisibility: async () => ({ hidden: new Set() }) }));

const { POST } = await import('@/app/api/runs/meetups/route');
const { PATCH } = await import('@/app/api/runs/meetups/[id]/route');
const post = (over: Record<string, unknown> = {}) => POST(new Request('http://x/api/runs/meetups', {
  method: 'POST', body: JSON.stringify({ date: '2026-12-24', startTime: '18:30', location: 'פארק', visibility: 'squad', ...over }),
}));
const runs = () => db.tables.run_meetups;
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-12-24T10:00:00Z'); // 12:00 in Israel
  vi.spyOn(console, 'error').mockImplementation(() => {});
  me = 'host'; pushes.length = 0;
  db = createMemoryDb({
    schema: {
      run_meetups: ['id', 'host_athlete_id', 'date', 'start_time', 'location', 'planned_pace', 'distance_km', 'notes', 'kind', 'lat', 'lng', 'audience', 'visibility', 'squad_id',
        'capacity', 'plan_id', 'plan_day', 'spot_id', 'area_label', 'area_lat', 'area_lng', 'planned_pace_to', 'status', 'created_at', 'previous_start_time', 'updated_time_at', 'soon_notified_at'],
      run_meetup_requests: ['id', 'meetup_id', 'athlete_id', 'status', 'created_at'],
      run_meetup_messages: ['id', 'meetup_id', 'athlete_id', 'body', 'kind', 'created_at'],
      run_meetup_invites: ['id', 'meetup_id', 'athlete_id'],
      athletes: ['id', 'group_id', 'status'],
      athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'start_time'],
    },
    unique: { run_meetups: [['id']], run_meetup_invites: [['meetup_id', 'athlete_id']] },
  });
  db.tables.athletes.push({ id: 'host', group_id: 'g1', status: 'active' }, { id: 'mate', group_id: 'g1', status: 'active' });
});
afterEach(() => vi.useRealTimers());

describe('a run today at an hour that already passed', () => {
  it.each(['11:59', '6:30', '00:00'])('%s at noon → 400 time_passed with a Hebrew sentence; no run, no push', async (startTime) => {
    const r = await post({ startTime });
    expect(r.status).toBe(400);
    const j = await r.json();
    // `field` is what the phones already read: "השעה לא תקינה", and not a 409, which they show as "the run is no longer open".
    expect(j).toMatchObject({ code: 'time_passed', field: 'startTime' });
    expect(j.error).toMatch(/כבר עברה/);
    expect(runs()).toHaveLength(0);
    expect(pushes).toHaveLength(0);
  });
  it.each<[string, Record<string, unknown>]>([['this very minute', { startTime: '12:00' }], ['later today', { startTime: '18:30' }], ['an early hour tomorrow', { date: '2026-12-25', startTime: '05:30' }]])('%s → published, the pack is told once', async (_n, over) => {
    expect((await post(over)).status).toBe(200);
    expect(runs()).toHaveLength(1);
    expect(pushes.map((p) => p.athleteId)).toEqual(['mate']);
  });
  it('the hour is Israel time, in summer too', async () => {
    at('2026-07-01T09:30:00Z'); // 12:30
    expect((await post({ date: '2026-07-01', startTime: '12:15' })).status).toBe(400);
    expect((await post({ date: '2026-07-01', startTime: '12:45' })).status).toBe(200);
  });
});

describe('PATCH: moving a run to an hour that already passed', () => {
  const RUN = 'run-1';
  const seed = (over: Record<string, unknown> = {}) => {
    runs().push({ id: RUN, host_athlete_id: 'host', date: '2026-12-24', start_time: '18:30', location: 'פארק', visibility: 'squad', squad_id: 'g1', audience: 'pack', status: 'open', ...over });
    db.tables.run_meetup_requests.push({ id: 'q1', meetup_id: RUN, athlete_id: 'mate', status: 'accepted', created_at: '2026-12-23T00:00:00Z' });
  };
  const patch = (body: unknown) => PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id: RUN }) });

  it.each(['11:59', '6:30'])('%s at noon → 400 time_passed; the run keeps its hour, nobody is told', async (startTime) => {
    seed();
    const r = await patch({ startTime });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: 'time_passed', field: 'startTime', error: expect.stringMatching(/כבר עברה/) });
    expect(runs()[0].start_time).toBe('18:30');
    expect(pushes).toHaveLength(0);
    expect(db.tables.run_meetup_messages).toHaveLength(0);
  });
  it('a run of yesterday can not be moved either', async () => {
    seed({ date: '2026-12-23' });
    expect((await patch({ startTime: '20:00' })).status).toBe(400);
    expect(pushes).toHaveLength(0);
  });
  it('later today, or an early hour of a run tomorrow → moved, the joiners are told', async () => {
    seed();
    expect((await patch({ startTime: '19:00' })).status).toBe(200);
    expect(pushes.map((p) => p.athleteId)).toEqual(['mate']);
    runs()[0].date = '2026-12-25';
    expect((await patch({ startTime: '5:30' })).status).toBe(200);
    expect(runs()[0].start_time).toBe('05:30');
  });
  it('a run that already started: the same hour again is no change and no error', async () => {
    seed({ start_time: '11:00' });
    expect((await patch({ startTime: '11:00' })).status).toBe(200);
    expect(pushes).toHaveLength(0);
  });
});

describe('the same run sent again (clientId)', () => {
  it('is the first run, and the pack is told once', async () => {
    const first = await (await post({ clientId: ID })).json();
    const again = await post({ clientId: ID });
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(first.id);
    expect(first.id).toBe(ID);
    expect(runs()).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });
  it('also when its hour passed in between', async () => {
    await post({ clientId: ID });
    at('2026-12-24T17:00:00Z');
    expect((await post({ clientId: ID })).status).toBe(200);
    expect(runs()).toHaveLength(1);
  });
  it('two at the same instant: one run, one push', async () => {
    const res = await Promise.all([post({ clientId: ID }), post({ clientId: ID })]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(runs()).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });
  it("somebody else's id → 409, nothing of theirs is told", async () => {
    await post({ clientId: ID });
    me = 'mate';
    const r = await post({ clientId: ID });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'clientId is taken', code: 'client_id_taken' });
  });
  it('a private run whose first request stopped before the invites: the repeat writes them, once', async () => {
    const priv = { clientId: ID, visibility: 'private', invitedIds: ['mate'] };
    await post(priv);
    db.tables.run_meetup_invites.length = 0;
    await post(priv); await post(priv);
    expect(db.tables.run_meetup_invites).toEqual([expect.objectContaining({ meetup_id: ID, athlete_id: 'mate' })]);
    expect(pushes).toHaveLength(1);
  });
  it('a run that is not private gets no invites from a repeat', async () => {
    await post({ clientId: ID });
    await post({ clientId: ID, visibility: 'private', invitedIds: ['mate'] });
    expect(db.tables.run_meetup_invites).toHaveLength(0);
  });
  it('cancelled in between → 409 cancelled, not "published"', async () => {
    await post({ clientId: ID });
    runs()[0].status = 'cancelled';
    const r = await post({ clientId: ID });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe('cancelled');
    expect(runs()).toHaveLength(1);
  });
  it('without one, two are two, as today; one that is not a uuid → 400', async () => {
    await post(); await post();
    expect(runs()).toHaveLength(2);
    expect((await post({ clientId: 'abc' })).status).toBe(400);
  });
});
