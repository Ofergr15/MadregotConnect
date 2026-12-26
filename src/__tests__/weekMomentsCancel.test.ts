// R35-01: a weekly message set for later can be taken back, and the answer says what really happened.
// R35-02: every message of the week reaches the trainee; the newest one does not replace the others.
// The real routes and lib on an in-memory DB. No push leaves: notifyAthletes is faked. Synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const COACH = '00000000-0000-4000-8000-0000000000c1';
const COACH2 = '00000000-0000-4000-8000-0000000000c2';
const RUNNER = '00000000-0000-4000-8000-0000000000a1';
const WEEK = '2026-12-20';
const NOW = '2026-12-21T10:00:00.000Z';
const LATER = '2026-12-21T17:30:00.000Z';

let db: ReturnType<typeof createMemoryDb>;
let caller: { athleteId: string | null; isStaff: boolean; isSuperUser: boolean };
let flagOn = true;
let failing = '';
const pushed: Array<{ athleteId: string; tag?: string; url?: string }> = [];

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => {
  const q = db.client.from(t);
  if (t === failing) q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'XX000', message: 'boom' } }).then(ok);
  return q;
} }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn }));
vi.mock('@/lib/push', () => ({ notifyAthletes: async (list: typeof pushed) => { pushed.push(...list); return []; } }));
let whileReading = () => {};
vi.mock('@/lib/academy/trainee-coaches', () => ({ traineeIdsOfCoach: async () => { whileReading(); return [RUNNER]; } }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireStaffCaller: async () => (caller.isStaff ? { denied: null, caller } : { denied: new Response('{}', { status: 403 }), caller }),
}));

const send = await import('@/app/api/academy/week-moments/send/route');
const save = await import('@/app/api/academy/week-moments/route');
const mine = await import('@/app/api/academy/week-moments/mine/route');
const { dispatchScheduledMoments } = await import('@/lib/academy/week-moments-server');

const as = (athleteId: string, isStaff = true) => { caller = { athleteId, isStaff, isSuperUser: false }; };
const answer = async (r: Response) => ({ status: r.status, body: await r.json() });
const cancel = async (kind = 'prep_tue') => {
  const del = (send as unknown as { DELETE: (r: Request) => Promise<Response> }).DELETE;
  return answer(await del(new Request(`http://x/api/academy/week-moments/send?weekStart=${WEEK}&kind=${kind}`, { method: 'DELETE' })));
};
const press = async (body: Record<string, unknown>) =>
  answer(await send.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ weekStart: WEEK, kind: 'prep_tue', ...body }) })));
const moment = (o: Record<string, unknown> = {}): Record<string, unknown> => {
  const row = { id: 'm1', week_start: WEEK, kind: 'prep_tue', author_id: COACH, body: 'words', goals: [], notes: {}, scheduled_at: LATER, sent_at: null, updated_at: NOW, ...o };
  db.tables.academy_week_moments.push(row);
  return row;
};
const tick = () => dispatchScheduledMoments(db.client, '2026-12-21T17:31:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  as(COACH); flagOn = true; whileReading = () => {}; failing = ''; pushed.length = 0;
  db = createMemoryDb({ schema: {
    academy_week_moments: ['id', 'week_start', 'kind', 'author_id', 'body', 'goals', 'notes', 'scheduled_at', 'sent_at', 'updated_at'],
    academy_week_moment_receipts: ['moment_id', 'athlete_id', 'delivered_at', 'read_at'],
    athletes: ['id', 'name'],
  } });
  db.tables.athletes.push({ id: COACH, name: 'Coach One' }, { id: COACH2, name: 'Coach Two' });
});

describe('DELETE /api/academy/week-moments/send: take back a scheduled message', () => {
  it('before the hour: it is a saved message again, the words stay, and the tick sends nothing', async () => {
    const row = moment();
    expect(await cancel()).toEqual({ status: 200, body: { cancelled: true, scheduledAt: null } });
    expect(row).toMatchObject({ scheduled_at: null, sent_at: null, body: 'words' });
    expect(await tick()).toEqual({ sent: 0 });
    expect(pushed).toEqual([]);
  });

  it('a second press, or one that was never scheduled: the same answer', async () => {
    moment({ scheduled_at: null });
    expect(await cancel()).toEqual({ status: 200, body: { cancelled: true, scheduledAt: null } });
  });

  it('after it was sent: says so, with the time, and changes nothing', async () => {
    const row = moment({ sent_at: '2026-12-21T09:00:00.000Z', scheduled_at: '2026-12-21T09:00:00.000Z' });
    expect(await cancel()).toEqual({ status: 409, body: { error: 'already sent', code: 'sent', sentAt: '2026-12-21T09:00:00.000Z' } });
    expect(row.scheduled_at).toBe('2026-12-21T09:00:00.000Z');
  });

  it("another coach: only their own message is looked at, the first coach's stays scheduled", async () => {
    const row = moment();
    as(COACH2);
    expect(await cancel()).toMatchObject({ status: 404, body: { code: 'not_saved' } });
    expect(row.scheduled_at).toBe(LATER);
  });

  it('a runner is refused, and nothing is written', async () => {
    const row = moment();
    as(RUNNER, false);
    expect((await cancel()).status).toBe(403);
    expect(row.scheduled_at).toBe(LATER);
    expect(db.log).toEqual([]);
  });

  it('closed while the switch is off, and 400 for an unknown message', async () => {
    moment();
    expect((await cancel('other')).status).toBe(400);
    flagOn = false;
    expect((await cancel()).status).toBe(404);
  });

  it('a write that failed is never "cancelled"', async () => {
    moment();
    failing = 'academy_week_moments';
    expect((await cancel()).status).toBe(500);
  });

  it("taken back between the tick's read and its send: not sent, so \"cancelled\" stays true", async () => {
    const row = moment();
    let reached = false;
    whileReading = () => { reached = true; row.scheduled_at = null; };
    expect(await tick()).toEqual({ sent: 0 });
    expect(reached).toBe(true);
    expect(row.sent_at).toBeNull();
    expect(pushed).toEqual([]);
  });

  it('one that nobody took back still goes out at its hour, once', async () => {
    const row = moment();
    expect(await tick()).toEqual({ sent: 1 });
    expect(row.sent_at).toBe('2026-12-21T17:31:00.000Z');
    expect(await tick()).toEqual({ sent: 0 });
    expect(pushed).toHaveLength(1);
  });
});

describe('POST /send and PUT around a scheduled message', () => {
  it('the week says that a send time can be taken back, so the app shows the button only then', async () => {
    const { body } = await answer(await save.GET(new Request(`http://x?weekStart=${WEEK}`)));
    expect(body.canCancel).toBe(true);
  });

  // The write that sets the time is the second one on the table: the first reads the message.
  const onSecond = (then: () => void) => {
    let n = 0;
    const from = db.client.from;
    db.client.from = (t: string) => { if (t === 'academy_week_moments' && ++n === 2) then(); return from(t); };
  };

  it('a time that was not saved is an error, never "will be sent at"', async () => {
    const row = moment({ scheduled_at: null });
    onSecond(() => { failing = 'academy_week_moments'; });
    expect((await press({ at: LATER })).status).toBe(500);
    expect(row.scheduled_at).toBeNull();
  });

  it('a new time for a message that went out meanwhile: already sent', async () => {
    const row = moment();
    onSecond(() => { row.sent_at = NOW; });
    expect(await press({ at: '2026-12-21T19:00:00.000Z' })).toMatchObject({ status: 409, body: { code: 'sent' } });
    expect(row.scheduled_at).toBe(LATER);
  });

  it('a time ahead is saved and said', async () => {
    const row = moment({ scheduled_at: null });
    expect(await press({ at: LATER })).toEqual({ status: 200, body: { scheduledAt: LATER } });
    expect(row).toMatchObject({ scheduled_at: LATER, sent_at: null });
  });

  it.each([['an hour ago', '2026-12-21T09:00:00.000Z'], ['in a minute', '2026-12-21T10:01:00.000Z']])('at: %s is refused in the words the app shows, and nobody gets it', async (_n, at) => {
    const row = moment({ scheduled_at: null });
    // 422: today's app shows `message` for it. A 409 it reads as "already sent".
    expect(await press({ at })).toEqual({ status: 422, body: { code: 'schedule_passed', error: expect.any(String), message: expect.stringMatching(/[א-ת]/) } });
    expect(row).toMatchObject({ sent_at: null, scheduled_at: null });
    expect(pushed).toEqual([]);
    expect(await press({})).toMatchObject({ status: 200, body: { recipients: 1 } }); // "now" in the same sheet
    expect(pushed).toHaveLength(1);
  });
  it('the hour it already waits for, asked again when it is over: set, and the tick sends it once', async () => {
    moment();
    vi.setSystemTime(new Date('2026-12-21T17:30:20.000Z'));
    expect(await press({ at: LATER })).toEqual({ status: 200, body: { scheduledAt: LATER } });
    expect(pushed).toEqual([]);
    await tick(); await tick();
    expect(pushed).toHaveLength(1);
  });
  it.each([[null], ['not a time'], [5]])('at: %s is a mistake, never "send to everybody now"', async (at) => {
    const row = moment();
    expect(await press({ at })).toMatchObject({ status: 400, body: { code: 'bad_time' } });
    expect(row).toMatchObject({ sent_at: null, scheduled_at: LATER });
    expect(pushed).toEqual([]);
  });

  it('no `at` is still "now", as the app sends it', async () => {
    const row = moment({ scheduled_at: null });
    expect(await press({})).toMatchObject({ status: 200, body: { recipients: 1 } });
    expect(row.sent_at).toBe(NOW);
  });

  it('correcting the words keeps the hour, sends nothing, and says when it goes out', async () => {
    const row = moment();
    const r = await answer(await save.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ weekStart: WEEK, kind: 'prep_tue', body: 'better words' }) })));
    expect(r).toEqual({ status: 200, body: { id: 'm1', saved: true, scheduledAt: LATER } });
    expect(row).toMatchObject({ body: 'better words', scheduled_at: LATER, sent_at: null });
    expect(pushed).toEqual([]);
  });
});

describe('two messages in one week', () => {
  // The join the fake can follow: the parent's id and its week, beside the receipt.
  const received = (id: string, readAt: string | null = null) => db.tables.academy_week_moment_receipts.push({
    moment_id: id, athlete_id: RUNNER, delivered_at: NOW, read_at: readAt, academy_week_moment_id: id, 'academy_week_moments.week_start': WEEK,
  });

  it('both are in the answer, also two of the same kind from two coaches, each with its coach and its own "read"', async () => {
    moment({ id: 'p1', kind: 'plan', sent_at: '2026-12-19T18:00:00Z', goals: [{ text: 'g' }] });
    moment({ id: 't1', sent_at: '2026-12-21T17:30:00Z' });
    moment({ id: 't2', author_id: COACH2, sent_at: '2026-12-21T18:00:00Z' });
    received('p1', NOW); received('t1'); received('t2');
    as(RUNNER, false);
    const { body } = await answer(await mine.GET(new Request(`http://x/api/academy/week-moments/mine?weekStart=${WEEK}`)));
    expect(body.moments.map((m: { id: string; coachName: string; readAt: string | null }) => [m.id, m.coachName, m.readAt])).toEqual([
      ['p1', 'Coach One', NOW], ['t1', 'Coach One', null], ['t2', 'Coach Two', null],
    ]);
    expect(body.moments[0].goals).toEqual([{ text: 'g' }]);
  });

  it('a week that could not be read is an error, not "no message"', async () => {
    failing = 'academy_week_moment_receipts';
    as(RUNNER, false);
    expect((await mine.GET(new Request(`http://x?weekStart=${WEEK}`))).status).toBe(500);
  });

  it("on the phone too: one coach's notification does not replace the other's", async () => {
    moment({ id: 't1' });
    moment({ id: 't2', author_id: COACH2 });
    await tick();
    const tags = pushed.map((p) => p.tag ?? '');
    expect(tags).toHaveLength(2);
    expect(new Set(tags).size).toBe(2);
    // Apple's limit for the id that replaces a notification; a longer one is dropped (lib/apns.ts).
    for (const kind of ['prep_tue', 'prep_fri', 'summary', 'plan']) expect(Buffer.byteLength(tags[0].replace('prep_tue', kind))).toBeLessThanOrEqual(64);
  });
});
