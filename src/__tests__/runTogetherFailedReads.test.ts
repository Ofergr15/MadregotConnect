import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * "Run together" ignored the errors of its reads: with one failed read a full run took one more, a "no" from the host was asked
 * again, and whoever tapped a push was told that the run does not exist. Synthetic people only.
 */
const schema = Object.fromEntries(Object.entries(expected.tables).map(([t, v]) => [t, Object.keys(v.columns)]));
const HOST = uid(), GUEST = uid(), OTHER = uid(), RUN = uid(), PACK = uid();
let db: ReturnType<typeof createMemoryDb>;
let me = GUEST;
let failing: { table: string; code: string; op?: string; when?: () => boolean } | null = null;
const pushes: Array<{ athleteId: string; kind: string }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireMember: async () => null }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: me, isStaff: false } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; kind: string }) => { pushes.push(p); } }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), callerVisibility: async () => ({ hidden: new Set(), sees: () => true }) }));
const requests = await import('@/app/api/runs/meetups/requests/route');

const board = await import('@/app/api/runs/meetups/route');
const one = await import('@/app/api/runs/meetups/[id]/route');
const wa = await import('@/app/api/runs/meetups/[id]/wa/route');

const params = { params: Promise.resolve({ id: RUN }) };
const fail = (table: string, code = '57014') => { failing = { table, code }; };
const run = (over: Record<string, unknown> = {}) => db.tables.run_meetups.push({ id: RUN, host_athlete_id: HOST, date: '2026-12-29', start_time: '18:30', location: 'Park', visibility: 'club', audience: 'club', status: 'open', capacity: null, ...over });
const asks = (athlete_id: string, status: string) => db.tables.run_meetup_requests.push({ id: uid(), meetup_id: RUN, athlete_id, status, created_at: '2026-12-28T10:00:00Z' });
const statusOf = (who: string) => db.tables.run_meetup_requests.find((r) => r.athlete_id === who)?.status ?? null;
const join = (id = RUN) => requests.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ meetupId: id }) }));
const leave = () => requests.DELETE(new Request(`http://x/?meetupId=${RUN}`, { method: 'DELETE' }));
const answer = (athleteId: string) => requests.PATCH(new Request('http://x/', { method: 'PATCH', body: JSON.stringify({ meetupId: RUN, athleteId, status: 'accepted' }) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-29T08:00:00Z'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  failing = null; me = GUEST; pushes.length = 0;
  db = createMemoryDb({
    schema,
    unique: { run_meetup_requests: [['meetup_id', 'athlete_id']] },
    // Only reads fail, unless a test says which save does.
    fail: (q) => (q.op === (failing?.op ?? 'select') && q.table === failing?.table && (failing.when?.() ?? true) ? { code: failing.code, message: 'not read' } : null),
  });
  db.tables.groups.push({ id: PACK, name: 'דבוקה 3' });
  for (const id of [HOST, GUEST, OTHER]) db.tables.athletes.push({ id, name: 'Synthetic', group_id: PACK, status: 'active', phone: '0500000000' });
});
afterEach(() => vi.useRealTimers());

describe('joining, when who is in could not be read', () => {
  it('a full run takes nobody more: 500, nothing saved, nobody told', async () => {
    run({ capacity: 2 }); asks(OTHER, 'accepted');
    fail('run_meetup_requests');
    expect((await join()).status).toBe(500);
    expect(statusOf(GUEST)).toBeNull();
    expect(pushes).toEqual([]);
    failing = null;
    expect(await (await join()).json()).toEqual({ status: 'waitlist' });
  });
  it('the count after the save failed: 500, not in and nobody told; whoever took the place meanwhile keeps it', async () => {
    run({ capacity: 2 });
    failing = { table: 'run_meetup_requests', code: '57014', when: () => statusOf(GUEST) === 'accepted' };
    expect((await join()).status).toBe(500);
    expect(statusOf(GUEST)).toBe('left');
    expect(pushes).toEqual([]);
    failing = null; asks(OTHER, 'accepted');
    expect(await (await join()).json()).toEqual({ status: 'waitlist' });
    expect(pushes).toEqual([]);
  });
  it('the count after the save failed and the place is still open: the next try is in, and the host hears it once', async () => {
    run({ capacity: 2 });
    failing = { table: 'run_meetup_requests', code: '57014', when: () => statusOf(GUEST) === 'accepted' };
    expect((await join()).status).toBe(500);
    failing = null;
    expect(await (await join()).json()).toEqual({ status: 'accepted' });
    expect(pushes.map((p) => p.athleteId)).toEqual([HOST]);
  });
  it('two took the last place and the later one could not be moved to the waitlist: 500, and not in', async () => {
    run({ capacity: 2 });
    let saves = 0;
    failing = { table: 'run_meetup_requests', code: '57014', op: 'update', when: () => ++saves === 1 };
    // The other one is in by the time of the count.
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      if (t === 'run_meetup_requests' && statusOf(GUEST) === 'accepted' && !statusOf(OTHER)) asks(OTHER, 'accepted');
      return from(t);
    }) as never);
    expect((await join()).status).toBe(500);
    expect(statusOf(GUEST)).toBe('left');
    expect(statusOf(OTHER)).toBe('accepted');
    expect(pushes).toEqual([]);
  });
  describe('somebody went to the waitlist because of a join that was taken back', () => {
    /** The count of GUEST's join fails; OTHER is on the waitlist by then. `later`: what fails after the take-back too. */
    const lost = async (later = false) => {
      run({ capacity: 2 });
      failing = { table: 'run_meetup_requests', code: '57014', when: () => {
        if (statusOf(GUEST) === 'accepted') { if (!statusOf(OTHER)) asks(OTHER, 'waitlist'); return true; }
        return later && statusOf(GUEST) === 'left';
      } };
      expect((await join()).status).toBe(500);
      expect(statusOf(GUEST)).toBe('left');
      failing = null;
    };
    it('they get the place and hear it once, also when more happens after it', async () => {
      await lost();
      expect(statusOf(OTHER)).toBe('accepted');
      expect(pushes.map((p) => [p.athleteId, p.kind])).toEqual([[OTHER, 'meetup_promoted']]);
      expect(await (await join()).json()).toEqual({ status: 'waitlist' });
      expect((await leave()).status).toBe(200);
      expect(pushes).toHaveLength(1);
    });
    it('two joins that fail together move them up once', async () => {
      await lost();
      failing = { table: 'run_meetup_requests', code: '57014', when: () => statusOf(GUEST) === 'accepted' };
      await Promise.all([join(), join()]);
      expect(pushes).toHaveLength(1);
    });
    it('the place could not be given on: a line in the log, nobody told, and the next one who leaves gives it', async () => {
      await lost(true);
      expect(statusOf(OTHER)).toBe('waitlist');
      expect(pushes).toEqual([]);
      expect(vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes('not given on'))).toHaveLength(1);
      expect((await leave()).status).toBe(200);
      expect(statusOf(OTHER)).toBe('accepted');
      expect(pushes).toHaveLength(1);
    });
  });
  it("the host's no stays a no", async () => {
    run({ visibility: 'private' }); asks(GUEST, 'declined');
    db.tables.run_meetup_invites.push({ meetup_id: RUN, athlete_id: GUEST });
    fail('run_meetup_requests');
    expect((await join()).status).toBe(500);
    expect(statusOf(GUEST)).toBe('declined');
    expect(pushes).toEqual([]);
  });
  it.each(['run_meetups', 'run_meetup_invites'])('%s not read → 500, not "no such run"', async (table) => {
    run({ visibility: 'private' });
    db.tables.run_meetup_invites.push({ meetup_id: RUN, athlete_id: GUEST });
    fail(table);
    expect((await join()).status).toBe(500);
  });
  it('a run that is not there, or an id that is no id → 404 as before; no invites table yet → joined as before', async () => {
    expect((await join()).status).toBe(404);
    fail('run_meetups', '22P02');
    expect((await join('not-an-id')).status).toBe(404);
    run(); fail('run_meetup_invites', '42P01');
    expect(await (await join()).json()).toEqual({ status: 'accepted' });
  });
});

describe('the place that opens, and the host who answers', () => {
  it('leaving while the waitlist could not be read is an error, and leaving again moves the first one up', async () => {
    run({ capacity: 2 }); asks(GUEST, 'accepted'); asks(OTHER, 'waitlist');
    fail('run_meetup_requests');
    expect((await leave()).status).toBe(500);
    failing = null;
    expect((await leave()).status).toBe(200);
    expect(statusOf(OTHER)).toBe('accepted');
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER]);
  });
  it('a host whose run could not be read is not told that it is not theirs', async () => {
    run({ visibility: 'private' }); asks(GUEST, 'pending'); me = HOST;
    fail('run_meetups');
    expect((await answer(GUEST)).status).toBe(500);
  });
});

describe('the board, the run and its WhatsApp, when a read failed', () => {
  const list = () => board.GET(new Request('http://x/api/runs/meetups?v=3'));
  const open = () => one.GET(new Request('http://x/'), params);
  const write = () => one.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ body: 'hello' }) }), params);
  const phone = () => wa.GET(new Request(`http://x/?to=${HOST}`), params);
  const mine = () => { run({ visibility: 'private' }); asks(GUEST, 'accepted'); db.tables.run_meetup_invites.push({ meetup_id: RUN, athlete_id: GUEST }); };

  it.each(['run_meetup_requests', 'run_meetup_invites', 'athletes', 'groups'])('%s: the board says it was not loaded, and not that there are no runs', async (table) => {
    mine();
    expect((await (await list()).json()).meetups).toHaveLength(1);
    fail(table);
    expect((await list()).status).toBe(500);
  });
  it.each(['run_meetups', 'run_meetup_requests', 'run_meetup_invites', 'athletes', 'groups'])('%s: the run says it was not loaded, and not that it does not exist', async (table) => {
    mine();
    expect((await open()).status).toBe(200);
    expect((await phone()).status).toBe(200);
    fail(table);
    expect((await open()).status).toBe(500);
    expect((await write()).status).toBe(500);
    expect((await phone()).status).toBe(500);
    expect(db.tables.run_meetup_messages).toHaveLength(0);
  });
  it('a run that is not there is still 404, and a missing invites table is still an empty one', async () => {
    expect((await open()).status).toBe(404);
    run(); fail('run_meetup_invites', '42P01');
    expect((await open()).status).toBe(200);
    expect((await (await list()).json()).meetups).toHaveLength(1);
  });
  it('messages that could not be read are said, and the run stays; no messages is no such note', async () => {
    mine();
    db.tables.run_meetup_messages.push({ id: uid(), meetup_id: RUN, athlete_id: HOST, body: 'at the gate', created_at: '2026-12-28T10:00:00Z' });
    expect(await (await open()).json()).not.toHaveProperty('messagesUnread');
    fail('run_meetup_messages');
    const j = await (await open()).json();
    expect(j).toMatchObject({ meetup: { id: RUN }, messages: [], messagesUnread: true });
  });
});
