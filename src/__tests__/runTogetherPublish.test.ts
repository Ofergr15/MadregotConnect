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
/** Whose message does not get as far as its inbox row: the server stopped, or the row was not written. */
const lost = new Set<string>();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: me, isStaff: false } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/youth/world', () => ({ isYouthCaller: async () => false }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; dedupKey?: string }) => {
  pushes.push(p);
  if (p.dedupKey && !lost.has(p.athleteId)) db.tables.scheduled_notifications.push({ dedup_key: p.dedupKey, created_at: new Date().toISOString() });
} }));
vi.mock('@/lib/runs/meetups-server', async (orig) => ({
  ...(await orig<object>()),
  rosterFull: async () => ({ people: new Map([['host', { id: 'host', name: 'H', avatarUrl: null, pack: null }]]), groupOf: new Map([['host', 'g1'], ['mate', 'g1']]) }),
}));
vi.mock('@/lib/runs/together-server', async (orig) => ({ ...(await orig<object>()), clubSpots: async () => [], hostStarts: async () => [] }));

vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), callerVisibility: async () => ({ hidden: new Set() }) }));

const { POST, DELETE } = await import('@/app/api/runs/meetups/route');
const { PATCH: ANSWER, DELETE: LEAVE } = await import('@/app/api/runs/meetups/requests/route');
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
  me = 'host'; pushes.length = 0; lost.clear();
  db = createMemoryDb({
    schema: {
      run_meetups: ['id', 'host_athlete_id', 'date', 'start_time', 'location', 'planned_pace', 'distance_km', 'notes', 'kind', 'lat', 'lng', 'audience', 'visibility', 'squad_id',
        'capacity', 'plan_id', 'plan_day', 'spot_id', 'area_label', 'area_lat', 'area_lng', 'planned_pace_to', 'status', 'created_at', 'previous_start_time', 'updated_time_at', 'soon_notified_at', 'cancel_note'],
      run_meetup_requests: ['id', 'meetup_id', 'athlete_id', 'status', 'created_at'],
      run_meetup_messages: ['id', 'meetup_id', 'athlete_id', 'body', 'kind', 'created_at'],
      run_meetup_invites: ['id', 'meetup_id', 'athlete_id'],
      scheduled_notifications: ['dedup_key', 'created_at'],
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

describe('the same answer to a join request again', () => {
  const seed = (status = 'pending', over: Record<string, unknown> = {}) => {
    runs().push({ id: 'run-1', host_athlete_id: 'host', date: '2026-12-24', start_time: '18:30', location: 'פארק', visibility: 'squad', squad_id: 'g1', audience: 'pack', status: 'open', ...over });
    db.tables.run_meetup_requests.push({ id: 'q1', meetup_id: 'run-1', athlete_id: 'mate', status, created_at: '2026-12-23T00:00:00Z' });
  };
  const answer = async (status: string) => {
    const r = await ANSWER(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ requestId: 'q1', status }) }));
    return { status: r.status, body: await r.json() };
  };
  const row = () => db.tables.run_meetup_requests[0].status;

  it('accepted twice: the same answer, told once', async () => {
    seed();
    expect(await answer('accepted')).toEqual({ status: 200, body: { status: 'accepted' } });
    expect(await answer('accepted')).toEqual({ status: 200, body: { status: 'accepted' } });
    expect(row()).toBe('accepted');
    expect(pushes.map((p) => p.athleteId)).toEqual(['mate']);
  });
  it('two at the same instant: told once', async () => {
    seed();
    await Promise.all([answer('accepted'), answer('accepted')]);
    expect(pushes).toHaveLength(1);
  });
  it('a changed answer works as before: declined tells nobody, accepted after it tells', async () => {
    seed('accepted');
    expect((await answer('declined')).body).toEqual({ status: 'declined' });
    expect(row()).toBe('declined');
    expect(pushes).toHaveLength(0);
    await answer('accepted');
    expect(row()).toBe('accepted');
    expect(pushes).toHaveLength(1);
  });
  it("somebody else's run is still refused, whatever the row says", async () => {
    seed('accepted');
    me = 'mate';
    expect((await answer('accepted')).status).toBe(403);
  });

  const cancel = async (note = '') => (await DELETE(new Request(`http://x/api/runs/meetups?id=run-1${note && `&note=${note}`}`, { method: 'DELETE' }))).status;
  it('a run cancelled twice: the joiners are told once', async () => {
    seed('accepted');
    expect([await cancel(), await cancel()]).toEqual([200, 200]);
    expect(runs()[0].status).toBe('cancelled');
    expect(pushes.map((p) => p.athleteId)).toEqual(['mate']);
  });
  const joins = (id: string, status = 'accepted') => db.tables.run_meetup_requests.push({ id: `q-${id}`, meetup_id: 'run-1', athlete_id: id, status, created_at: '2026-12-23T00:00:00Z' });
  const heard = () => pushes.map((p) => p.athleteId).sort();
  it('cancelled, and the server stopped before everybody was told: cancelled again, only who was missed is told, by both doors', async () => {
    seed('accepted'); joins('second'); joins('third', 'waitlist');
    lost.add('second').add('third');
    await cancel('rain');
    pushes.length = 0; lost.delete('second');
    expect(await cancel('rain')).toBe(200);
    expect(heard()).toEqual(['second', 'third']);
    pushes.length = 0; lost.clear();
    const again = () => PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ cancel: true, note: 'rain' }) }), { params: Promise.resolve({ id: 'run-1' }) });
    expect((await again()).status).toBe(200);
    expect(heard()).toEqual(['third']);
    expect((await again()).status).toBe(200);
    expect(heard()).toEqual(['third']);
  });
  it('a cancelled run still takes no other change', async () => {
    seed('accepted', { status: 'cancelled', cancel_note: null });
    expect((await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ startTime: '19:00' }) }), { params: Promise.resolve({ id: 'run-1' }) })).status).toBe(409);
    expect(pushes).toHaveLength(0);
  });
  it('another note is told to everybody; what was told and cannot be read is told again', async () => {
    seed('accepted');
    await cancel(); await cancel('rain');
    expect(heard()).toEqual(['mate', 'mate']);
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'scheduled_notifications') throw new Error('timeout'); return from(t); }) as never;
    await cancel('rain');
    expect(pushes).toHaveLength(3);
  });
  it('who joined cannot be read: an error, not a quiet success, and cancelling again tells them', async () => {
    seed('accepted');
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => (t === 'run_meetup_requests' ? { select: () => ({ eq: async () => ({ data: null, error: { code: '57014' } }) }) } : from(t))) as never;
    expect(await cancel()).toBe(500);
    db.client.from = from;
    expect(await cancel()).toBe(200);
    expect(heard()).toEqual(['mate']);
  });
  it('accepted, but the message never got out: accepted again tells it', async () => {
    seed(); lost.add('mate');
    await answer('accepted'); lost.clear();
    await answer('accepted'); await answer('accepted');
    expect(pushes).toHaveLength(2);
  });
  it('left and asked again: the yes to the first ask does not hide the new one', async () => {
    seed(); await answer('accepted');
    at('2026-12-24T11:00:00Z');
    Object.assign(db.tables.run_meetup_requests[0], { status: 'pending', created_at: new Date().toISOString() });
    lost.add('mate'); await answer('accepted'); lost.clear();
    pushes.length = 0;
    await answer('accepted'); await answer('accepted');
    expect(heard()).toEqual(['mate']);
  });
  it.each([['cancelled', { status: 'cancelled' }], ['over', { start_time: '08:00' }], ['of yesterday', { date: '2026-12-23' }]])('a yes again to a run that is %s: the same answer, nobody is told', async (_, over) => {
    seed('accepted', over);
    expect(await answer('accepted')).toEqual({ status: 200, body: { status: 'accepted' } });
    expect(heard()).toEqual([]);
  });
  it('a yes again when the first one was saved and the places were not counted: nobody is moved, and nobody hears that they are in', async () => {
    seed('accepted', { capacity: 2 }); joins('early');
    db.tables.run_meetup_requests[1].created_at = '2026-12-22T00:00:00Z';
    expect((await answer('accepted')).body).toEqual({ status: 'accepted' });
    expect(row()).toBe('accepted');
    expect(heard()).toEqual([]);
  });
  it('two at the same instant with no place left: on the waitlist, and nobody hears that they are in', async () => {
    seed('pending', { capacity: 2 }); joins('early');
    db.tables.run_meetup_requests[1].created_at = '2026-12-22T00:00:00Z';
    await Promise.all([answer('accepted'), answer('accepted')]);
    expect(row()).toBe('waitlist');
    expect(heard()).toEqual([]);
  });
  it.each([['accepted', 410, { error: 'They already left', code: 'left' }], ['declined', 200, { status: 'left' }]])('%s for somebody who already left: %i, they stay out and nobody is told', async (say, status, body) => {
    seed('left');
    expect(await answer(say)).toEqual({ status, body });
    expect(row()).toBe('left');
    expect(heard()).toEqual([]);
  });
  it('they leave while the host is answering: refused as well, and they are not put back in', async () => {
    seed();
    const from = db.client.from.bind(db.client);
    // The run is read between the request and the answer to it.
    db.client.from = ((t: string) => { if (t === 'run_meetups') db.tables.run_meetup_requests[0].status = 'left'; return from(t); }) as never;
    expect((await answer('accepted')).status).toBe(410);
    expect(row()).toBe('left');
    db.tables.run_meetup_requests[0].status = 'pending';
    expect(await answer('declined')).toEqual({ status: 200, body: { status: 'left' } });
    expect(row()).toBe('left');
    expect(heard()).toEqual([]);
  });
  it('an earlier ask accepted after later ones filled the run: on the waitlist, and whoever is in stays in', async () => {
    seed('pending', { capacity: 3 }); joins('later'); joins('latest');
    db.tables.run_meetup_requests[1].created_at = db.tables.run_meetup_requests[2].created_at = '2026-12-23T09:00:00Z';
    expect(await answer('accepted')).toEqual({ status: 200, body: { status: 'waitlist' } });
    expect(db.tables.run_meetup_requests.map((r) => r.status)).toEqual(['waitlist', 'accepted', 'accepted']);
    expect(heard()).toEqual([]);
  });
  it('the last place is still given', async () => {
    seed('pending', { capacity: 3 }); joins('later');
    expect((await answer('accepted')).body).toEqual({ status: 'accepted' });
    expect(heard()).toEqual(['mate']);
  });
  it('who is in cannot be read: an error, and nobody hears that they are in', async () => {
    seed('pending', { capacity: 2 }); joins('early');
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as { select: (c: string) => unknown };
      if (t !== 'run_meetup_requests') return q;
      const select = q.select.bind(q);
      q.select = (c: string) => (c.startsWith('athlete_id') ? { eq: () => ({ eq: async () => ({ data: null, error: { code: '57014' } }) }) } : select(c));
      return q;
    }) as never;
    expect((await answer('accepted')).status).toBe(500);
    expect(heard()).toEqual([]);
  });
  it('a yes again while there is a place for them: told', async () => {
    seed('accepted', { capacity: 3 }); joins('early');
    expect((await answer('accepted')).body).toEqual({ status: 'accepted' });
    expect(heard()).toEqual(['mate']);
  });
  it('moved up from the waitlist and told so: a yes again does not tell them a second time', async () => {
    seed('waitlist', { capacity: 2 }); joins('early');
    me = 'early';
    expect((await LEAVE(new Request('http://x/api/runs/meetups/requests?meetupId=run-1', { method: 'DELETE' }))).status).toBe(200);
    expect(row()).toBe('accepted');
    expect(heard()).toEqual(['mate']);
    me = 'host';
    expect((await answer('accepted')).body).toEqual({ status: 'accepted' });
    expect(heard()).toEqual(['mate']);
  });
  it('moved up, but that message never got out: a yes again tells them', async () => {
    seed('waitlist', { capacity: 2 }); joins('early');
    me = 'early'; lost.add('mate');
    await LEAVE(new Request('http://x/api/runs/meetups/requests?meetupId=run-1', { method: 'DELETE' }));
    me = 'host'; lost.clear(); pushes.length = 0;
    await answer('accepted');
    expect(heard()).toEqual(['mate']);
  });
  it.each([['cancelled', { status: 'cancelled' }], ['over', { start_time: '08:00' }], ['of yesterday', { date: '2026-12-23' }]])('a first yes to a run that is %s: refused, nothing saved, nobody is told', async (_, over) => {
    seed('pending', over);
    expect(await answer('accepted')).toEqual({ status: 409, body: { error: 'This run is no longer open', code: 'closed' } });
    expect(row()).toBe('pending');
    expect(heard()).toEqual([]);
  });
  it('a no to a run that is over is saved as before', async () => {
    seed('pending', { start_time: '08:00' });
    expect((await answer('declined')).body).toEqual({ status: 'declined' });
    expect(row()).toBe('declined');
  });
  it.each([[2, 3], [1, 2]])('%i places, %i quick yeses all saved before any is counted: the places are filled, and who is in hears it once', async (places, taps) => {
    seed('pending', { capacity: places + 1 });
    for (let i = 1; i < taps; i++) joins(`p${i}`, 'pending');
    const from = db.client.from.bind(db.client);
    let counting = 0, open = () => {};
    const allSaved = new Promise<void>((done) => { open = done; });
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as { select: (c: string) => unknown };
      if (t !== 'run_meetup_requests') return q;
      const select = q.select.bind(q);
      q.select = (c: string) => {
        if (c !== 'athlete_id') return select(c);
        return { eq: (a: string, x: string) => ({ eq: async (b: string, y: string) => {
          if (++counting === taps) open();
          await allSaved;
          return (select(c) as { eq: (k: string, v: string) => { eq: (k: string, v: string) => PromiseLike<unknown> } }).eq(a, x).eq(b, y);
        } }) };
      };
      return q;
    }) as never;
    const ids = db.tables.run_meetup_requests.map((r) => r.id as string);
    const said = await Promise.all(ids.map((requestId) => ANSWER(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ requestId, status: 'accepted' }) }))));
    expect(said.map((r) => r.status)).toEqual(ids.map(() => 200));
    const inside = db.tables.run_meetup_requests.filter((r) => r.status === 'accepted').map((r) => r.athlete_id as string);
    expect(inside).toHaveLength(places);
    expect(db.tables.run_meetup_requests.filter((r) => r.status === 'waitlist')).toHaveLength(taps - places);
    expect(heard()).toEqual([...inside].sort());
  });
  it('cancelled by somebody else: refused, also when it is cancelled already', async () => {
    seed('accepted', { status: 'cancelled', cancel_note: null });
    me = 'mate';
    expect(await cancel()).toBe(403);
    expect(pushes).toHaveLength(0);
  });
});
