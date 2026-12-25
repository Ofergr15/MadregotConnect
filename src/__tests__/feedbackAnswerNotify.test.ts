// A runner answers in their workout-feedback thread: the coach who wrote there last hears it,
// and nobody else. FIXTURE only; the transport is stubbed and records what it was given.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

let n = 0;
let now = Date.parse('2026-12-20T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'email', 'role', 'extra_roles', 'is_super_user', 'status', 'name', 'avatar_url', 'is_academy', 'academy_coach_id', 'coach_id', 'academy_band_id', 'academy_pace_offset_sec'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'pain_detail', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'athlete_last_read_at', 'coach_last_read_at', 'created_at'],
    workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
    scheduled_notifications: ['id', 'dedup_key', 'created_at'],
  },
  defaults: { workout_feedback_messages: () => ({ id: `m${++n}`, created_at: iso(now) }) },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), isSuperUser: () => false }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: async () => caller }));
vi.mock('@/lib/notifications/feedback-recipients', async (orig) => ({
  ...(await orig<typeof import('@/lib/notifications/feedback-recipients')>()),
  feedbackRecipients: async (_db: unknown, runner: string) => (runner === 'tr'
    ? { ids: ['ac1', 'manager'], to: 'coach', academy: true }
    : { ids: clubCoaches, to: 'coach', academy: false }),
}));
let academyCoaches: string[] = [];
let clubCoaches: string[] = [];
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/trainee-coaches')>()),
  coachIdsOf: async () => academyCoaches,
  traineeIdsOfCoach: async (_db: unknown, id: string) => (academyCoaches.includes(id) ? ['tr'] : []),
}));
interface Sent { athleteId: string; kind: string; category: string; url: string; tag: string; dedupKey: string; copy: (l: 'he' | 'en') => { title: string; body: string } }
const sent: Sent[] = [];
let failSend = false;
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (p: Sent) => {
    if (failSend) throw new Error('push down');
    sent.push(p);
    // The inbox row notifyAthlete writes, which the burst rule reads.
    db.tables.scheduled_notifications.push({ id: `n${++n}`, dedup_key: p.dedupKey, created_at: iso(now) });
    return { subscriptions: 1, delivered: 1 };
  },
}));

const as = (id: string) => {
  const row = person(id);
  caller = { denied: null, caller: { email: row.email, athleteId: id, isStaff: row.role !== 'runner', isSuperUser: false, role: row.role, roles: [row.role] } };
};
const person = (id: string) => db.tables.athletes.find((r) => r.id === id) as Record<string, unknown>;
const post = async (who: string, body: string, fb = 'fb1') => {
  as(who);
  const { POST } = await import('@/app/api/workout-feedback/[id]/messages/route');
  return POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ body }) }), { params: Promise.resolve({ id: fb }) });
};
const said = (sender: string, at: number, fb = 'fb1') =>
  db.tables.workout_feedback_messages.push({ id: `m${++n}`, feedback_id: fb, sender_athlete_id: sender, body: 'x', created_at: iso(at) });
/** Who was told about a runner's answer (a coach's own message notifies the runner, not counted here). */
const told = () => sent.filter((s) => s.kind === 'feedback_answer').map((s) => s.athleteId);
const MIN = 60_000;

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  sent.length = 0; failSend = false;
  now = Date.parse('2026-12-20T12:00:00.000Z');
  vi.useFakeTimers({ toFake: ['Date'], now });
  academyCoaches = ['ac1'];
  clubCoaches = ['c1', 'c2'];
  for (const [id, role, academy] of [
    ['run', 'runner', false], ['mate', 'runner', false], ['tr', 'runner', true],
    ['c1', 'coach', false], ['c2', 'coach', false], ['admin', 'admin', false],
    ['ac1', 'academy_coach', false], ['ac2', 'academy_coach', false], ['manager', 'admin', false],
  ] as const) {
    db.tables.athletes.push({ id, email: `${id}@example.test`, role, extra_roles: [], is_super_user: false, status: 'active', name: `N-${id}`, avatar_url: null, is_academy: academy, academy_coach_id: null, coach_id: COACH_ID, academy_band_id: null, academy_pace_offset_sec: null });
  }
  db.tables.workout_feedback.push(
    { id: 'fb1', athlete_id: 'run', garmin_activity_id: 7, pain_detail: 'knee', coach_reply: null, coach_reply_at: null, coach_reply_by: null },
    { id: 'fbT', athlete_id: 'tr', garmin_activity_id: null, pain_detail: null, coach_reply: null, coach_reply_at: null, coach_reply_by: null },
  );
});
const at = (ms: number) => { now = ms; vi.setSystemTime(ms); };

describe('who hears a runner\'s answer', () => {
  it('the coach who wrote last in the thread, and no other staff', async () => {
    said('c1', now - 60 * MIN); said('c2', now - 30 * MIN);
    expect((await post('run', 'my knee hurts')).status).toBe(200);
    expect(told()).toEqual(['c2']);
  });
  it('the staff tool\'s one-line reply counts as the last reply', async () => {
    said('c2', now - 60 * MIN);
    Object.assign(db.tables.workout_feedback[0], { coach_reply: 'rest', coach_reply_at: iso(now - 30 * MIN), coach_reply_by: 'c1@example.test' });
    await post('run', 'ok');
    expect(told()).toEqual(['c1']);
  });
  it('"handled" with no words is not a reply: the thread\'s author still hears it', async () => {
    said('c1', now - 60 * MIN);
    Object.assign(db.tables.workout_feedback[0], { coach_reply_at: iso(now - 30 * MIN), coach_reply_by: 'c2@example.test' });
    await post('run', 'ok');
    expect(told()).toEqual(['c1']);
  });
  it('no coach replied yet: nobody', async () => {
    await post('run', 'one more thing');
    expect(sent).toEqual([]);
  });
  it.each(['removed', 'disconnected'])('the last coach is %s: the runner\'s own coaches, not the admins', async (status) => {
    said('c1', now - 60 * MIN);
    person('c1').status = status;
    await post('run', 'ok');
    expect(told()).toEqual(['c2']);
  });
  it('the last writer is no longer staff: not told', async () => {
    said('c1', now - 60 * MIN);
    person('c1').role = 'runner';
    await post('run', 'ok');
    expect(told()).toEqual(['c2']);
  });
  it('an academy coach who no longer has the trainee is not told; the linked coach is, the managers are not', async () => {
    said('ac2', now - 60 * MIN, 'fbT');
    await post('tr', 'ok', 'fbT');
    expect(told()).toEqual(['ac1']);
  });
  it('nobody left to tell: nobody, and the answer is still saved', async () => {
    said('c1', now - 60 * MIN);
    person('c1').status = 'removed';
    clubCoaches = [];
    expect((await post('run', 'ok')).status).toBe(200);
    expect(sent).toEqual([]);
    expect(db.tables.workout_feedback_messages.some((m) => m.body === 'ok')).toBe(true);
  });
  it('a coach\'s message tells the runner only', async () => {
    said('c1', now - 60 * MIN);
    await post('c2', 'well done');
    expect(sent.map((s) => [s.athleteId, s.kind])).toEqual([['run', 'feedback_reply']]);
  });
});

describe('what it says and where it opens', () => {
  it('a name and no word of the feedback; the link names the thread', async () => {
    said('c1', now - 60 * MIN);
    await post('run', 'my knee hurts');
    const p = sent[0];
    expect(p).toMatchObject({ kind: 'feedback_answer', category: 'management', url: '/dashboard/workout-feedback?feedback=fb1', tag: 'feedback-answer-fb1' });
    expect(p.copy('he')).toEqual({ title: '💬 תשובה חדשה מ-N-run', body: 'על המשוב לאימון' });
    expect(p.copy('en')).toEqual({ title: '💬 New reply from N-run', body: 'On their workout feedback' });
    expect(JSON.stringify([p, p.copy('he'), p.copy('en')])).not.toMatch(/knee/);
  });
  it('a failed push logs no health text and does not fail the send', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    said('c1', now - 60 * MIN); failSend = true;
    expect((await post('run', 'my knee hurts')).status).toBe(200);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/knee|N-run/);
    warn.mockRestore();
  });
});

describe('one per burst', () => {
  it('answers within 10 minutes are one; a later one is news', async () => {
    const t0 = now;
    said('c1', t0 - 60 * MIN);
    await post('run', 'a'); at(t0 + 2 * MIN); await post('run', 'b'); at(t0 + 9 * MIN); await post('run', 'c');
    expect(told()).toEqual(['c1']);
    at(t0 + 11 * MIN); await post('run', 'd');
    expect(told()).toEqual(['c1', 'c1']);
  });
  it('the coach replied in between: the next answer is told at once', async () => {
    const t0 = now;
    said('c1', t0 - 60 * MIN);
    await post('run', 'a'); at(t0 + 2 * MIN); await post('c1', 'and today?'); at(t0 + 3 * MIN); await post('run', 'b');
    expect(told()).toEqual(['c1', 'c1']);
  });
});

describe('everyone told can open the thread', () => {
  const opens = async (fb: string) => {
    for (const id of told()) {
      const p = person(id); const roles = [p.role as string, ...(p.extra_roles as string[])];
      caller = { denied: null, caller: { email: p.email, athleteId: id, isStaff: roles.some((r) => r !== 'runner'), isSuperUser: p.is_super_user, role: p.role, roles } };
      const { GET } = await import('@/app/api/workout-feedback/[id]/messages/route');
      expect((await GET(new Request('http://x'), { params: Promise.resolve({ id: fb }) })).status, id).toBe(200);
    }
  };
  it.each([
    ['a coach by an extra role', 'run', 'fb1', { role: 'runner', extra_roles: ['coach'] }, ['mate']],
    ['a super user', 'run', 'fb1', { is_super_user: true }, ['mate']],
    ['an academy manager, on a trainee', 'tr', 'fbT', { extra_roles: ['academy_manager'] }, ['mate']],
    ['an academy manager, on a club runner: the club coaches instead', 'run', 'fb1', { extra_roles: ['academy_manager'] }, ['c1', 'c2']],
    ['an academy coach of someone else: the linked coach instead', 'tr', 'fbT', { role: 'academy_coach' }, ['ac1']],
  ])('%s', async (_n, runner, fb, patch, want) => {
    Object.assign(person('mate'), patch);
    said('mate', now - 60 * MIN, fb);
    await post(runner, 'ok', fb);
    expect(told()).toEqual(want);
    await opens(fb);
  });
});

describe('permissions are unchanged', () => {
  it('a teammate is 403, an academy coach of someone else 404; nothing is saved or sent', async () => {
    said('c1', now - 60 * MIN);
    expect((await post('mate', 'hi')).status).toBe(403);
    expect((await post('ac2', 'hi')).status).toBe(404);
    expect(db.tables.workout_feedback_messages).toHaveLength(1);
    expect(sent).toEqual([]);
  });
});
