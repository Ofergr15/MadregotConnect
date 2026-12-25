// What a coach is told after an answer to a run: a thread that could not be read is not "gone", and
// "the trainee got a notification" is said only when one was accepted. Synthetic people, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'email', 'role', 'name', 'avatar_url'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'athlete_last_read_at', 'coach_last_read_at', 'created_at'],
    workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
    academy_workout_feedback: ['id', 'athlete_id', 'workout_date', 'activity_id', 'author_id', 'execution', 'effort', 'action', 'lap_comments', 'note', 'rendered', 'metric', 'sent_at', 'updated_at'],
  },
});
let readFails = false;
const failed = { data: null, error: { code: '57014', message: 'timeout' } };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    ...db.client,
    from: (t: string) => {
      if (!readFails || t !== 'workout_feedback') return db.client.from(t);
      const q = { select: () => q, eq: () => q, maybeSingle: async () => failed };
      return q;
    },
  }),
}));
const coach = { email: 'coach@example.test', athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: async () => ({ denied: null, caller: coach }),
}));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: coach }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<typeof import('@/lib/academy/pairing-server')>()), mayCoach: async () => true }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('not configured'); } }));
const push = vi.hoisted(() => ({ calls: 0, answer: async (): Promise<unknown> => undefined }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => { push.calls++; return push.answer(); } }));

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  readFails = false;
  push.calls = 0;
  push.answer = async () => ({ subscriptions: 1, delivered: 1 });
  db.tables.athletes.push({ id: 'ath', email: 'ath@example.test', role: 'runner', name: 'A', avatar_url: null });
});

describe('a run\'s thread that could not be read', () => {
  const params = () => ({ params: Promise.resolve({ id: 'fb1' }) });
  const route = () => import('@/app/api/workout-feedback/[id]/messages/route');
  const post = () => new Request('http://x', { method: 'POST', body: JSON.stringify({ body: 'כל הכבוד' }) });

  it('is a server error for a read and for a message, never "not found"', async () => {
    readFails = true;
    expect((await (await route()).GET(new Request('http://x'), params())).status).toBe(500);
    expect((await (await route()).POST(post(), params())).status).toBe(500);
    expect(push.calls).toBe(0);
  });
  it('one that is not there is still "not found"', async () => {
    expect((await (await route()).GET(new Request('http://x'), params())).status).toBe(404);
    expect((await (await route()).POST(post(), params())).status).toBe(404);
  });
});

describe('a review that was saved and did not reach the chat', () => {
  const save = async () => {
    const { POST } = await import('@/app/api/academy/feedback/route');
    const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'ath', date: '2026-12-20', activityId: '7', execution: ['on_plan'], action: 'keep', note: 'יפה' }) }));
    return { status: r.status, body: await r.json() as { saved?: boolean; delivered?: boolean; message?: string } };
  };
  const plain = 'המשוב נשמר, אבל עוד לא הגיע לשיחה.';

  it('says that the trainee was notified only when a phone took the notification', async () => {
    const r = await save();
    expect(r).toMatchObject({ status: 200, body: { saved: true, delivered: false } });
    expect(r.body.message).toBe(`${plain} המתאמן קיבל התראה.`);
  });
  it.each([
    ['no phone', async () => ({ subscriptions: 0, delivered: 0 })],
    ['nobody knows', async () => ({ subscriptions: 1, delivered: null })],
    ['the notification failed', async () => { throw new Error('push'); }],
  ])('%s: only that it was saved', async (_name, answer) => {
    push.answer = answer;
    expect((await save()).body.message).toBe(plain);
    expect(push.calls).toBe(1);
  });
  it('a corrected review notifies nobody, and says no more than saved', async () => {
    db.tables.academy_workout_feedback.push({ id: 'r1', athlete_id: 'ath', workout_date: '2026-12-20', activity_id: '7' });
    expect((await save()).body.message).toBe(plain);
    expect(push.calls).toBe(0);
  });
});
