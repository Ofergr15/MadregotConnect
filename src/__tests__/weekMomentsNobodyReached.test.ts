import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * R3-20: the weekly message was stamped "sent" before anyone was looked up, so a failed read, or a coach with no trainees,
 * left it sent with nobody reached and no way to send it. Now it is sent only when it has somebody to go to.
 */

type Q = QueryLog & { payload: unknown };
let db: ReturnType<typeof createMemoryDb>;
let fail: (q: Q) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const pushed = vi.fn(async (list: Array<{ athleteId: string }>) => list.map(() => ({ status: 'fulfilled' as const, value: null })));
vi.mock('@/lib/push', () => ({ notifyAthletes: (l: Array<{ athleteId: string }>) => pushed(l) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach' } }) }));

const { sendMoment, dispatchScheduledMoments } = await import('@/lib/academy/week-moments-server');
const { POST } = await import('@/app/api/academy/week-moments/send/route');
const NOW = '2026-12-14T18:00:00.000Z', WEEK = '2026-12-13';
const moment = (id = 'm') => db.tables.academy_week_moments.find((m) => m.id === id)!;
const press = async (o: Record<string, unknown> = {}) => {
  const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ weekStart: WEEK, kind: 'plan', ...o }) }));
  return { status: r.status, json: await r.json() };
};
const addMoment = (id: string, author: string, o: Record<string, unknown> = {}) => db.tables.academy_week_moments.push({
  id, week_start: WEEK, kind: 'plan', author_id: author, body: 'שלום', goals: [], notes: {}, scheduled_at: null, sent_at: null, updated_at: null, ...o,
});

beforeEach(() => {
  fail = () => false; pushed.mockClear();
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
  db.tables.athletes.push(
    { id: 'coach', coach_id: COACH_ID, name: 'Dana', academy_coach_id: null }, { id: 'alone', coach_id: COACH_ID, name: 'Guy', academy_coach_id: null },
    { id: 'a', coach_id: COACH_ID, name: 'A', academy_coach_id: 'coach' }, { id: 'b', coach_id: COACH_ID, name: 'B', academy_coach_id: 'other' },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: 'a', coach_id: 'coach' }, { athlete_id: 'b', coach_id: 'coach' });
  addMoment('m', 'coach');
});

const BREAKS: Array<[string, (q: Q) => boolean]> = [
  ['the message', (q) => q.table === 'academy_week_moments' && q.op === 'select' && !!q.columns?.includes('body')],
  ['the trainees', (q) => q.table === 'athletes' && q.op === 'select' && q.filters.some((f) => f.startsWith('academy_coach_id'))],
  ['the shared trainees', (q) => q.table === 'academy_trainee_coaches'],
  ['the mark', (q) => q.table === 'academy_week_moments' && q.op === 'update' && (q.payload as { sent_at?: string }).sent_at != null],
  ['the receipts', (q) => q.table === 'academy_week_moment_receipts'],
];

describe('sending', () => {
  it.each(BREAKS)('%s failed: an error, not sent, and the next press sends to everyone', async (_n, b) => {
    fail = b;
    expect((await press()).status).toBe(500);
    expect(moment().sent_at).toBeNull();
    expect(pushed).not.toHaveBeenCalled();
    fail = () => false;
    const again = await press();
    expect(again).toMatchObject({ status: 200, json: { recipients: 2 } });
    expect(moment().sent_at).toBeTruthy();
    expect(pushed.mock.calls[0][0].map((x) => x.athleteId).sort()).toEqual(['a', 'b']);
  });

  it('nobody was reached and the mark could not be taken back: it is said', async () => {
    fail = (q) => q.table === 'academy_week_moment_receipts' || (q.table === 'academy_week_moments' && q.op === 'update' && (q.payload as { sent_at?: string | null }).sent_at === null);
    expect((await press()).status).toBe(500);
    expect(vi.mocked(console.error).mock.calls.some(([m]) => String(m).includes('still reads as sent'))).toBe(true);
  });

  it('a coach with no trainees: refused in words the app shows, and not marked as sent', async () => {
    db.tables.athletes.forEach((a) => { a.academy_coach_id = null; });
    db.tables.academy_trainee_coaches = [];
    const r = await press();
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ code: 'no_trainees', message: expect.stringMatching(/אין לך/) });
    expect(moment().sent_at).toBeNull();
  });

  it('sent by somebody else between the two reads: 409, as any message that was sent', async () => {
    const real = db.client.from;
    let reads = 0;
    db.client.from = (t: string) => { if (t === 'academy_week_moments' && ++reads === 2) moment().sent_at = NOW; return real(t); };
    expect(await press()).toMatchObject({ status: 409, json: { code: 'sent' } });
    expect(pushed).not.toHaveBeenCalled();
  });

  it('a time that was not saved is an error, not "will be sent"', async () => {
    fail = (q) => q.table === 'academy_week_moments' && q.op === 'update';
    expect((await press({ at: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(500);
  });
});

describe('the tick', () => {
  const due = { scheduled_at: '2026-12-14T17:00:00.000Z' };
  it('one message that failed stays scheduled, and the others still go', async () => {
    moment().scheduled_at = due.scheduled_at;
    addMoment('m2', 'other', due);
    db.tables.academy_trainee_coaches.push({ athlete_id: 'b', coach_id: 'other' });
    fail = (q) => q.table === 'academy_week_moment_receipts' && (q.payload as Array<{ moment_id: string }>)?.[0]?.moment_id === 'm';
    expect(await dispatchScheduledMoments(db.client, NOW)).toEqual({ sent: 1 });
    expect(moment().sent_at).toBeNull();
    expect(moment().scheduled_at).toBe(due.scheduled_at);
    expect(moment('m2').sent_at).toBe(NOW);
    fail = () => false;
    expect(await dispatchScheduledMoments(db.client, NOW)).toEqual({ sent: 2 });
  });

  it('nobody to send to: back to a saved message, so it does not come up on every tick', async () => {
    addMoment('m3', 'alone', due);
    expect(await dispatchScheduledMoments(db.client, NOW)).toEqual({ sent: 0 });
    expect(moment('m3')).toMatchObject({ sent_at: null, scheduled_at: null });
  });

  it('sendMoment says so when nobody is there', async () => {
    addMoment('m4', 'alone');
    expect(await sendMoment(db.client, 'm4', NOW)).toEqual({ sent: 0, nobody: true });
  });
});
