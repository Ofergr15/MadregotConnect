// The runner's reply screen: who answered (a name, never an address), and a push url that
// names the feedback even when it is about no run. FIXTURE only; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { feedbackReplyUrl } from '@/lib/academy/member-links';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'email', 'role', 'name', 'avatar_url', 'is_academy'],
    athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time', 'perceived_rpe', 'perceived_feel'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at', 'athlete_last_read_at', 'coach_last_read_at', 'created_at'],
    workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), isSuperUser: () => false }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const real = await orig<typeof import('@/lib/auth/self-or-staff')>();
  return {
    ...real,
    resolveVerifiedCaller: async () => caller,
    requireCallerForAthlete: async (_req: Request, id: string) => (real.mayActFor(caller.caller, id)
      ? { denied: null, caller: caller.caller }
      : { denied: new Response('{}', { status: 403 }), caller: caller.caller }),
  };
});
const pushes: Array<{ url: string }> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { url: string }) => { pushes.push(p); } }));

const as = (id: string, role = 'runner') => {
  caller = { denied: null, caller: { email: `${id}@example.test`, athleteId: id, isStaff: role !== 'runner', isSuperUser: false, role, roles: [role] } };
};
const row = (id: string) => db.tables.workout_feedback.find((r) => r.id === id) as Record<string, unknown>;
const T = (h: number) => `2026-12-20T${String(h).padStart(2, '0')}:00:00.000Z`;

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  pushes.length = 0;
  for (const [id, role, name] of [['run', 'runner', 'Noa'], ['mate', 'runner', 'Mate'], ['c1', 'coach', 'Coach One'], ['c2', 'coach', 'Coach Two']]) {
    db.tables.athletes.push({ id, email: `${id}@example.test`, role, name, avatar_url: null, is_academy: false });
  }
  const base = { athlete_id: 'run', pain: true, pain_detail: 'knee', coach_reply: 'rest tomorrow', coach_reply_at: T(8), coach_reply_by: 'c1@example.test' };
  db.tables.workout_feedback.push(
    { ...base, id: 'fbRun', garmin_activity_id: 7 },
    { ...base, id: 'fbNoRun', garmin_activity_id: null },
  );
});

const readOne = async () => (await import('@/app/api/workout-feedback/route')).GET(new Request('http://x/api/workout-feedback?athleteId=run&activityId=7'));
const thread = async (id: string) => (await import('@/app/api/workout-feedback/[id]/messages/route')).GET(new Request('http://x'), { params: Promise.resolve({ id }) });
const handled = async (ids: string[]) => (await import('@/app/api/workout-feedback/handled/route')).POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ ids }) }));

describe('the answer says which coach wrote it', () => {
  it('the runner and staff read the name; the email is never in the answer', async () => {
    for (const who of [['run', 'runner'], ['c2', 'coach']] as const) {
      as(who[0], who[1]);
      for (const res of [await readOne(), await thread('fbRun')]) {
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('Coach One');
        expect(text).not.toContain('example.test');
        expect(text).not.toContain('coach_reply_by');
      }
    }
  });
  it('another runner gets neither the words nor the name', async () => {
    as('mate');
    for (const res of [await readOne(), await thread('fbRun')]) {
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain('Coach One');
    }
  });
  it('a report about no run: the thread read carries the one-line answer, signed', async () => {
    as('run');
    expect((await (await thread('fbNoRun')).json()).coachReply).toEqual({ body: 'rest tomorrow', createdAt: T(8), senderName: 'Coach One' });
  });
  it('"handled" with no words is not a reply, and a deleted account is a null name', async () => {
    as('run');
    Object.assign(row('fbRun'), { coach_reply: null });
    expect((await (await thread('fbRun')).json()).coachReply).toBeNull();
    expect((await (await readOne()).json()).existing.coach_reply_name).toBeNull();
    Object.assign(row('fbRun'), { coach_reply: 'x', coach_reply_by: 'gone@example.test' });
    expect((await (await readOne()).json()).existing.coach_reply_name).toBeNull();
  });
});

describe('marking handled does not re-sign another coach\'s words', () => {
  it('keeps the author, and moves the time only to the runner\'s last message', async () => {
    db.tables.workout_feedback_messages.push({ id: 'm1', feedback_id: 'fbRun', sender_athlete_id: 'run', body: 'ok', created_at: T(9) });
    as('c2', 'coach');
    expect(await (await handled(['fbRun', 'fbNoRun'])).json()).toEqual({ handled: 2 });
    expect(row('fbRun')).toMatchObject({ coach_reply_by: 'c1@example.test', coach_reply_at: T(9) });
    expect(row('fbNoRun')).toMatchObject({ coach_reply_by: 'c1@example.test', coach_reply_at: T(8) });
  });
  it('a row with no written reply is stamped as before', async () => {
    Object.assign(row('fbRun'), { coach_reply: null, coach_reply_at: null, coach_reply_by: null });
    as('c2', 'coach');
    await handled(['fbRun']);
    expect(row('fbRun').coach_reply_by).toBe('c2@example.test');
    expect(row('fbRun').coach_reply_at).not.toBeNull();
  });
});

describe('feedback_reply url', () => {
  it('keeps every parameter it had and adds the feedback id', async () => {
    const url = (g: number | null) => feedbackReplyUrl(db.client as never, 'run', g, 'fb1');
    expect(await url(7)).toBe('/dashboard/feedback?activity=7&feedback=fb1');
    expect(await url(null)).toBe('/dashboard?feedback=fb1');
    db.tables.athletes[0].is_academy = true;
    expect(await url(null)).toBe('/dashboard/academy?feedback=fb1');
    db.tables.athlete_activities.push({ id: 'a', athlete_id: 'run', garmin_activity_id: 7, start_time: '2026-12-19T06:00:00' });
    expect(await url(7)).toBe('/dashboard/academy?open=2026-12-19&feedback=fb1');
  });
  it('both staff reply routes send it', async () => {
    as('c1', 'coach');
    await (await import('@/app/api/workout-feedback/reply/route')).POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ feedbackId: 'fbNoRun', reply: 'hi' }) }));
    await (await import('@/app/api/workout-feedback/[id]/messages/route')).POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ body: 'hi' }) }), { params: Promise.resolve({ id: 'fbRun' }) });
    expect(pushes.map((p) => p.url)).toEqual(['/dashboard?feedback=fbNoRun', '/dashboard/feedback?activity=7&feedback=fbRun']);
  });
});
