// R54-02: a weekly message whose send was cut in the middle goes on, only to those who did not get it, and nobody
// gets it twice. A person's receipt is written before their notification. Real lib on an in-memory DB; synthetic ids.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

type Q = QueryLog & { payload: unknown };
let db: ReturnType<typeof createMemoryDb>;
let fail: (q: Q) => boolean = () => false;
let flagOn = true;
let pushed: string[] = [];
// `lose`: the write lands, and its answer does not come back.
let lose: (rows: Array<{ athlete_id: string }>) => boolean = () => false;
const client = () => ({ from: (t: string) => {
  const q = db.client.from(t);
  const upsert = q.upsert.bind(q);
  q.upsert = (rows: Array<{ athlete_id: string }>, o: unknown) => {
    if (t === 'academy_week_moment_receipts' && lose(rows)) {
      const run = q.then.bind(q);
      q.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run(() => ({ data: null, error: { message: 'answer lost' } })).then(ok, bad);
    }
    return upsert(rows, o);
  };
  return q;
} }) as never;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach' } }) }));
vi.mock('@/lib/push', () => ({ notifyAthletes: async (l: Array<{ athleteId: string }>) => { pushed.push(...l.map((x) => x.athleteId)); return []; } }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn }));

const { sendMoment, dispatchScheduledMoments, traineeWeek } = await import('@/lib/academy/week-moments-server');
const { POST } = await import('@/app/api/academy/week-moments/send/route');
const AT = '2026-12-14T18:00:00.000Z';
const NEXT = '2026-12-14T18:05:00.000Z';
const ALL = Array.from({ length: 25 }, (_, i) => `t${String(i).padStart(2, '0')}`);
const tick = (now = NEXT) => dispatchScheduledMoments(db.client, now);
const moment = () => db.tables.academy_week_moments[0];
const receipts = () => db.tables.academy_week_moment_receipts;
const got = (ids: string[], more: Record<string, unknown> = {}) => receipts().push(...ids.map((athlete_id) => ({ moment_id: 'm', athlete_id, delivered_at: AT, read_at: null, ...more })));
const holds = (q: Q, id: string) => q.table === 'academy_week_moment_receipts' && q.op === 'upsert' && (q.payload as Array<{ athlete_id: string }>).some((r) => r.athlete_id === id);

beforeEach(() => {
  fail = () => false; lose = () => false; flagOn = true; pushed = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'academy_coach_id'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_week_moments: ['id', 'week_start', 'kind', 'author_id', 'body', 'goals', 'notes', 'scheduled_at', 'sent_at', 'updated_at'],
      academy_week_moment_receipts: ['moment_id', 'athlete_id', 'delivered_at', 'read_at'],
    },
    fail: (q) => (fail(q) ? { message: 'timeout' } : null),
  });
  db.tables.athletes.push({ id: 'coach', coach_id: COACH_ID, name: 'Dana', academy_coach_id: null },
    ...ALL.map((id) => ({ id, coach_id: COACH_ID, name: id, academy_coach_id: 'coach' })));
  db.tables.academy_week_moments.push({ id: 'm', week_start: '2026-12-13', kind: 'plan', author_id: 'coach', body: 'words', goals: [], notes: {}, scheduled_at: null, sent_at: null, updated_at: null });
});

describe('a send that did not reach everybody', () => {
  it('a part that failed: the others get it, the answer says how many wait, and the next tick reaches only them', async () => {
    fail = (q) => holds(q, 't12');
    const r = await sendMoment(db.client, 'm', AT);
    expect(r).toEqual({ sent: 15, waiting: 10 });
    expect(moment().sent_at).toBe(AT);
    expect(pushed).not.toContain('t12');
    fail = () => false;
    expect(await tick()).toEqual({ sent: 10 });
    expect([...pushed].sort()).toEqual(ALL);
    expect(await tick()).toEqual({ sent: 0 });
    expect(pushed).toHaveLength(25);
  });

  it('cut after the mark, before anybody got it: everybody gets it from the next tick, once', async () => {
    moment().sent_at = AT;
    expect(await tick()).toEqual({ sent: 25 });
    expect([...pushed].sort()).toEqual(ALL);
    expect(moment().sent_at).toBe(AT);
  });

  it('cut in the middle: only those with no receipt, also when some have read it', async () => {
    moment().sent_at = AT;
    got(ALL.slice(0, 10), { read_at: AT }); got(ALL.slice(10, 17));
    expect(await tick()).toEqual({ sent: 8 });
    expect([...pushed].sort()).toEqual(ALL.slice(17));
  });

  it('two runs at the same moment: each person once', async () => {
    moment().sent_at = AT;
    await Promise.all([tick(), tick()]);
    expect([...pushed].sort()).toEqual(ALL);
  });

  it.each([['the trainees', 'athletes'], ['who got it', 'academy_week_moment_receipts']])('%s cannot be read: nothing goes out, and the run after it goes on', async (_n, table) => {
    moment().sent_at = AT;
    got(ALL.slice(0, 20));
    fail = (q) => q.table === table && q.op === 'select';
    expect(await tick()).toEqual({ sent: 0 });
    expect(pushed).toEqual([]);
    fail = () => false;
    expect(await tick()).toEqual({ sent: 5 });
  });

  it('nobody got it at all: an error, and it is not marked as sent; a receipt left behind does not hold back the next send', async () => {
    fail = (q) => q.table === 'academy_week_moment_receipts';
    await expect(sendMoment(db.client, 'm', AT)).rejects.toMatchObject({ message: 'timeout' });
    expect(moment().sent_at).toBeNull();
    fail = () => false;
    got(['t03']);
    expect(await sendMoment(db.client, 'm', NEXT)).toEqual({ sent: 25 });
    expect([...pushed].sort()).toEqual(ALL);
    expect(receipts()).toHaveLength(25);
  });
});

// R58-01: the receipts were saved and the answer was lost. The coach saw "failed", pressed again, and nobody was notified.
describe('the answer of a save was lost', () => {
  const press = async () => {
    const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ weekStart: '2026-12-13', kind: 'plan' }) }));
    return { status: r.status, body: await r.json() };
  };
  const noRead = (q: Q) => q.table === 'academy_week_moment_receipts' && q.op === 'select';

  it('what was saved is looked up: everybody is notified at the first press', async () => {
    lose = () => true;
    expect(await press()).toMatchObject({ status: 200, body: { recipients: 25 } });
    expect([...pushed].sort()).toEqual(ALL);
    expect((await press()).status).toBe(409);
    expect(pushed).toHaveLength(25);
  });

  it('and it cannot be looked up either: "failed", and the next press notifies everybody, once', async () => {
    lose = () => true; fail = noRead;
    expect((await press()).status).toBe(500);
    expect(moment().sent_at).toBeNull();
    expect(pushed).toEqual([]);
    lose = () => false; fail = () => false;
    expect(await press()).toMatchObject({ status: 200, body: { recipients: 25 } });
    expect([...pushed].sort()).toEqual(ALL);
    expect(receipts()).toHaveLength(25);
  });

  it('only for some of them: they are notified too, and the tick has nothing left', async () => {
    lose = (rows) => rows.some((r) => r.athlete_id === 't12');
    expect(await press()).toMatchObject({ status: 200, body: { recipients: 25 } });
    expect([...pushed].sort()).toEqual(ALL);
    moment().sent_at = AT;
    expect(await tick()).toEqual({ sent: 0 });
  });

  it('two presses at the same moment: one sends, the other hears "already sent", each person once', async () => {
    const r = await Promise.all([press(), press()]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect([...pushed].sort()).toEqual(ALL);
    expect(receipts()).toHaveLength(25);
  });

  it("clearing touches this message's receipts only, and never those of a message that was sent", async () => {
    receipts().push({ moment_id: 'other', athlete_id: 't01', delivered_at: AT, read_at: AT });
    got(['t02']);
    await press();
    expect(receipts().filter((r) => r.moment_id === 'other')).toEqual([{ moment_id: 'other', athlete_id: 't01', delivered_at: AT, read_at: AT }]);
    const deletes = () => db.log.filter((q) => q.op === 'delete');
    expect(deletes().map((q) => [q.table, q.filters])).toEqual([['academy_week_moment_receipts', ['moment_id=eq.m']]]);
    await press(); await tick();
    expect(deletes()).toHaveLength(1);
    expect(receipts()).toHaveLength(26);
  });

  it('receipts that cannot be cleared: an error before anybody is notified, and it stays unsent', async () => {
    got(['t02']);
    fail = (q) => q.op === 'delete';
    expect((await press()).status).toBe(500);
    expect(moment().sent_at).toBeNull();
    expect(pushed).toEqual([]);
  });
});

describe('what is not a cut send', () => {
  it('an old message is not sent to somebody who joined the coach days later', async () => {
    moment().sent_at = AT;
    got(ALL.slice(0, 24));
    expect(await tick('2026-12-16T18:00:00.000Z')).toEqual({ sent: 0 });
  });

  it('one that is being sent right now is left to its own run', async () => {
    moment().sent_at = AT;
    expect(await tick('2026-12-14T18:00:30.000Z')).toEqual({ sent: 0 });
  });

  it('the switch is off for the coach: nothing goes on', async () => {
    moment().sent_at = AT;
    flagOn = false;
    expect(await tick()).toEqual({ sent: 0 });
    expect(pushed).toEqual([]);
  });

  it('a message whose mark was taken back is not shown to somebody who holds a receipt', async () => {
    receipts().push({ moment_id: 'm', athlete_id: 't01', read_at: null, academy_week_moment_id: 'm', 'academy_week_moments.week_start': '2026-12-13' });
    expect(await traineeWeek(db.client, 't01', '2026-12-13')).toEqual([]);
    moment().sent_at = AT;
    expect(await traineeWeek(db.client, 't01', '2026-12-13')).toHaveLength(1);
  });
});
