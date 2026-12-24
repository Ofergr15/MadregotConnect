import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';

/**
 * R36-01: the academy's lists are its trainees of now. Somebody removed keeps `is_academy`
 * and their coach, and somebody invited has it before anybody approved them, so a list that
 * reads the flag alone shows both, and a test round invites them. One rule, `isRosterTrainee`,
 * wherever the academy lists or counts its trainees.
 */

type Row = Record<string, unknown>;
const ME = 'coach-1';
const person = (id: string, over: Row = {}): Row => ({
  id, name: id, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', academy_coach_id: ME,
  academy_band_id: null, academy_bands: null, group_id: null, availability: null, avatar_url: null, gender: null, ...over,
});
const OUT = ['removed', 'disconnected', 'applicant'];
const db: Record<string, Row[]> = {};
/** Whose runs a route asks for. */
const runsOf: string[][] = [];
/** Tables whose next read fails. */
const failNext: string[] = [];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let rows = [...(db[table] ?? [])];
      let answer: { data: unknown; error: unknown } | null = null;
      if (failNext.includes(table)) { failNext.splice(failNext.indexOf(table), 1); answer = { data: null, error: { message: 'down' } }; }
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'or', 'gte', 'limit', 'is', 'lte', 'lt', 'not', 'neq']) q[m] = () => q;
      Object.assign(q, {
        eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
        in: (c: string, vs: unknown[]) => { if (table === 'athlete_activities') runsOf.push(vs as string[]); rows = rows.filter((r) => vs.includes(r[c])); return q; },
        range: (f: number, t: number) => { rows = rows.slice(f, t + 1); return q; },
        insert: (row: Row) => { (db[table] ??= []).push({ id: `new-${db[table].length}`, ...row }); answer = { data: null, error: null }; return q; },
        update: (row: Row) => {
          const done = () => { rows.forEach((r) => Object.assign(r, row)); return { data: rows[0] ?? null, error: null }; };
          Object.assign(q, { single: async () => done(), then: (ok: (v: unknown) => unknown) => ok(done()) });
          return q;
        },
        single: async () => ({ data: db[table].at(-1), error: null }),
        delete: () => { answer = { data: null, error: null }; return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => ok(answer ?? { data: rows, error: null }),
      });
      return q;
    },
  }),
}));

const who = vi.hoisted(() => ({ caller: {} as Record<string, unknown> }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: who.caller }),
  requireStaffCaller: async () => ({ denied: null, caller: who.caller }),
}));
const setPair = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  requireAcademyManager: async () => ({ denied: null, caller: who.caller }),
  visibleTraineeIds: async () => null,
  setPairCoaches: setPair,
}));
const told = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/academy/loop-notify', async (orig) => ({
  ...(await orig<object>()),
  notifyTestInvited: async (_db: unknown, o: { athleteId: string }) => { told.push(o.athleteId); },
}));
const asked = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/academy/thread', async (orig) => ({ ...(await orig<object>()), academyChannelId: (id: string) => `academy-${id}` }));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  upsertStreamUsersFromAthletes: async () => {},
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: { $in: string[] } }) => {
      asked.push(...f.id.$in);
      return f.id.$in.map((id) => ({
        id, countUnread: () => 0, addMembers: async () => ({}),
        state: { members: {}, read: {}, messages: [{ user: { id: id.replace('academy-', '') }, created_at: '2026-12-01T06:00:00Z', text: 'hi' }] },
      }));
    },
  }),
}));

const round = await import('@/app/api/academy/test-round/route');
const board = await import('@/app/api/academy/test-invitation/board/route');
const one = await import('@/app/api/academy/test-invitation/route');
const coaches = await import('@/app/api/academy/coaches/route');
const candidates = await import('@/app/api/academy/candidates/route');
const summary = await import('@/app/api/academy/summary/route');
const trends = await import('@/app/api/academy/trends/route');
const { readHub } = await import('@/lib/academy/hub-server');
const tests = await import('@/app/api/academy/tests/route');
const inbox = await import('@/app/api/academy/threads/inbox/route');
const assign = await import('@/app/api/academy/assign/route');
const stats = await import('@/app/api/academy/stats/route');
const { loadUnhandled } = await import('@/lib/academy/ask-coach-unhandled-server');
const { createServerClient } = await import('@/lib/supabase/server');

const COACH = { athleteId: ME, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'], email: 'c@example.test' };
const MANAGER = { athleteId: 'boss', isStaff: true, isSuperUser: true, role: 'admin', roles: ['admin'], email: 'm@example.test' };
const get = (url: string) => new Request(`http://x${url}`);
const post = (url: string, body: unknown) => new Request(`http://x${url}`, { method: 'POST', body: JSON.stringify(body) });
const patch = (body: unknown) => new Request('http://x/api/academy/test-invitation', { method: 'PATCH', body: JSON.stringify(body) });
const ids = (rows: { athleteId: string }[]) => rows.map((r) => r.athleteId).sort();
const invitation = (athlete_id: string): Row => ({ id: `inv-${athlete_id}`, athlete_id, protocol: '30min', proposed_slots: [], confirmed_slot: null, status: 'proposed', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' });

beforeEach(() => {
  runsOf.length = 0; failNext.length = 0; told.length = 0; asked.length = 0; setPair.mockClear();
  who.caller = MANAGER;
  for (const k of Object.keys(db)) delete db[k];
  db.athletes = [
    person('in'), person('paused', { status: 'paused' }),
    person('removed', { status: 'removed' }), person('disconnected', { status: 'disconnected' }), person('applicant', { approved: false, status: 'invited' }),
    person(ME, { is_academy: false, role: 'academy_coach', academy_capacity: 3 }), person('stranger', { academy_coach_id: 'coach-2' }),
  ];
  db.academy_test_invitations = [];
});

describe.each([['manager', MANAGER], ['coach', COACH]])('the academy lists, %s', (_n, caller) => {
  const now = caller === MANAGER ? ['in', 'paused', 'stranger'] : ['in', 'paused'];
  beforeEach(() => { who.caller = caller; });

  it('test board: they are not offered an invitation, and one that is still open is shown', async () => {
    db.academy_test_invitations = [invitation('paused'), invitation('removed')];
    const j = await (await board.GET(get('/api/academy/test-invitation/board'))).json();
    expect(j.rows.map((r: { invite: { athleteId: string } }) => r.invite.athleteId)).toEqual(['paused', 'removed']);
    expect(ids(j.invitable)).toEqual(now.filter((id) => id !== 'paused'));
    expect(db.academy_test_invitations).toHaveLength(2);
  });

  it.each(OUT)('one invitation: %s is refused in words, nothing written or told, and an open one can be cancelled', async (id) => {
    const slots = ['2099-09-17T04:00:00.000Z'];
    const said = { error: 'ההזמנה לא נשלחה: אין כרגע חברות פעילה במועדון.', code: 'not_member' };
    const r = await one.POST(post('/api/academy/test-invitation', { athleteId: id, slots }));
    expect([r.status, await r.json()]).toEqual([422, said]);
    expect(db.academy_test_invitations).toEqual([]);
    db.academy_test_invitations = [invitation(id)];
    const again = await one.PATCH(patch({ id: `inv-${id}`, action: 'offer', slots }));
    expect([again.status, await again.json()]).toEqual([422, said]);
    expect(told).toEqual([]);
    expect((await one.PATCH(patch({ id: `inv-${id}`, action: 'cancel' }))).status).toBe(200);
    expect(db.academy_test_invitations).toMatchObject([{ status: 'cancelled' }]);
  });

  it('one invitation: a trainee of now, paused too, is invited', async () => {
    for (const id of ['in', 'paused']) expect((await one.POST(post('/api/academy/test-invitation', { athleteId: id, slots: ['2099-09-17T04:00:00.000Z'] }))).status, id).toBe(200);
    expect(told).toEqual(['in', 'paused']);
  });

  it('tests list: who is missing a test is a trainee of now', async () => {
    const j = await (await tests.GET(get('/api/academy/tests'))).json();
    expect(ids(j.rows)).toEqual(now);
  });

  it("tests: one removed person's own page still opens", async () => {
    expect((await tests.GET(get('/api/academy/tests?athleteId=removed'))).status).toBe(200);
  });

  it('chat list: no thread for them, and their channel is not asked for', async () => {
    const j = await (await inbox.GET(get('/api/academy/threads/inbox'))).json();
    expect(ids(j.rows)).toEqual(now);
    expect(asked.sort()).toEqual(now.map((id) => `academy-${id}`));
  });

  it('a round goes on without them: not invited, not told, and said so', async () => {
    const r = await round.POST(post('/api/academy/test-round', { athleteIds: ['removed', 'in', 'applicant'], slots: ['2099-09-17T04:00:00.000Z'] }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ invited: ['in'], failed: [{ athleteId: 'removed', reason: 'not_member' }, { athleteId: 'applicant', reason: 'not_member' }] });
    expect(db.academy_test_invitations.map((i) => i.athlete_id)).toEqual(['in']);
    expect(told).toEqual(['in']);
  });
});

it("a round with another coach's trainee is still refused whole", async () => {
  who.caller = COACH;
  expect((await round.POST(post('/api/academy/test-round', { athleteIds: ['in', 'stranger'], slots: ['2099-09-17T04:00:00.000Z'] }))).status).toBe(403);
  expect(db.academy_test_invitations).toEqual([]);
});

it('assigning a coach: only trainees of now take a seat', async () => {
  // Two of three seats are taken; the three who are out would have filled it.
  const r = await assign.POST(post('/api/academy/assign', { athleteId: 'stranger', coachIds: [ME] }));
  expect(r.status).toBe(200);
  expect(setPair).toHaveBeenCalled();
});

it('assigning again the coach somebody not approved yet already has is no new seat, also when that coach is full', async () => {
  db.athletes.find((a) => a.id === ME)!.academy_capacity = 2;
  const again = (athleteId: string) => assign.POST(post('/api/academy/assign', { athleteId, coachIds: [ME] }));
  expect((await again('applicant')).status).toBe(200);
  expect((await again('stranger')).status).toBe(409);
});

it("a coach's number is the same everywhere: the coaches list, the picker, the hub; the card counts the same people", async () => {
  const list = await (await coaches.GET(get('/api/academy/coaches'))).json();
  expect(list.coaches).toMatchObject([{ id: ME, trainees: 2 }]);
  const picker = await (await candidates.GET(get('/api/academy/candidates'))).json();
  expect(picker.coaches).toMatchObject([{ id: ME, trainees: 2 }]);
  const hub = await readHub({ view: 'manager', views: ['manager'], callerId: 'boss', scope: null });
  expect(hub.trainees.map((t) => t.athleteId).sort()).toEqual(['in', 'paused', 'stranger']);
  expect(await (await summary.GET(get('/api/academy/summary'))).json()).toMatchObject({ trainees: 3, unpaired: 0 });
});

describe('an academy coach stops coaching', () => {
  const stop = () => coaches.PUT(new Request('http://x/api/academy/coaches', { method: 'PUT', body: JSON.stringify({ athleteId: ME, coach: false }) }));
  const role = () => db.athletes.find((a) => a.id === ME)!.role;

  it('with a trainee of now: refused, and nobody is unpaired', async () => {
    expect((await stop()).status).toBe(409);
    expect(setPair).not.toHaveBeenCalled();
    expect(role()).toBe('academy_coach');
  });

  it('with only people who are out: each loses this coach and keeps another one', async () => {
    db.athletes = db.athletes.filter((a) => !['in', 'paused'].includes(String(a.id)));
    db.academy_trainee_coaches = [{ athlete_id: 'removed', coach_id: ME }, { athlete_id: 'removed', coach_id: 'coach-2' }];
    expect((await stop()).status).toBe(200);
    expect([...setPair.mock.calls].sort()).toEqual([
      ['applicant', [], 'coach_role_removed'], ['disconnected', [], 'coach_role_removed'], ['removed', ['coach-2'], 'coach_role_removed'],
    ]);
    expect(role()).toBe('runner');
  });

  it('with a trainee of now the count missed, its read having failed: refused, and nobody is unpaired', async () => {
    db.athletes = db.athletes.filter((a) => !['in', 'paused'].includes(String(a.id)));
    db.academy_trainee_coaches = [{ athlete_id: 'stranger', coach_id: ME }];
    failNext.push('academy_trainee_coaches');
    const res = await stop();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'coach_has_trainees', trainees: 1 });
    expect(failNext).toEqual([]);
    expect(setPair).not.toHaveBeenCalled();
    expect(role()).toBe('academy_coach');
  });

  it('a pairing that did not end: the role stays, so a second try does it all', async () => {
    db.athletes = db.athletes.filter((a) => !['in', 'paused'].includes(String(a.id)));
    setPair.mockResolvedValueOnce({ ok: false });
    expect((await stop()).status).toBe(500);
    expect(role()).toBe('academy_coach');
  });
});

it('the trends chart reads the runs of trainees of now', async () => {
  expect((await trends.GET(get('/api/academy/trends'))).status).toBe(200);
  expect([...runsOf[0]].sort()).toEqual(['in', 'paused', 'stranger']);
});

it('the academy numbers count trainees of now', async () => {
  db.athlete_activities = [...OUT, 'in'].map((athlete_id, i) => ({ id: `r${i}`, athlete_id, distance: 1000, duration: 300, start_time: '2025-01-01T06:00:00Z', activity_type: 'running' }));
  const j = await (await stats.GET(get('/api/academy/stats'))).json();
  expect(ids(j.athletes)).toEqual(['in', 'paused', 'stranger']);
  expect(j.team).toMatchObject({ athletes: 3, totalRuns: 1 });
});

it('questions nobody answered: not of somebody who is out', async () => {
  const { rows } = await loadUnhandled(createServerClient() as never, { nowMs: Date.parse('2026-12-02T06:00:00Z') });
  expect(ids(rows)).toEqual(['in', 'paused', 'stranger']);
});
