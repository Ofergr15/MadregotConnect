// Decision 28.11 (#204): an academy coach answers only their own trainees' feedback.
// The thread and "handled" routes held that line; the coach-reply route and the single
// feedback read did not — `isStaff` includes academy_coach, so any club runner's
// feedback could be answered (and the runner pushed), and its pain details read.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'email', 'role', 'name', 'avatar_url', 'is_academy'],
    athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time', 'perceived_rpe', 'perceived_feel'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at', 'created_at'],
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const real = await orig<typeof import('@/lib/auth/self-or-staff')>();
  return {
    ...real,
    resolveVerifiedCaller: async () => caller,
    requireCallerForAthlete: async (_req: Request, id: string) => {
      if (!real.mayActFor(caller.caller, id)) return { denied: new Response('{}', { status: 403 }), caller: caller.caller };
      return { denied: null, caller: caller.caller };
    },
  };
});
const pushes: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string }) => { pushes.push(p.athleteId); } }));
vi.mock('@/lib/academy/member-links', () => ({ feedbackReplyUrl: async () => '/x' }));
// The academy coach 'ac' coaches 'trainee' only.
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/trainee-coaches')>()),
  traineeIdsOfCoach: async (_db: unknown, coachId: string) => (coachId === 'ac' ? ['trainee'] : []),
  coachIdsByTrainee: async () => new Map([['trainee', ['ac']]]),
}));

const as = (id: string, role: string) =>
  ({ denied: null, caller: { email: `${id}@example.test`, athleteId: id, isStaff: role !== 'runner', isSuperUser: false, role, roles: [role] } });

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  pushes.length = 0;
  db.tables.athletes.push(
    { id: 'trainee', email: 'trainee@example.test', role: 'runner', name: 'T', avatar_url: null, is_academy: true },
    { id: 'other', email: 'other@example.test', role: 'runner', name: 'O', avatar_url: null },
    { id: 'ac', email: 'ac@example.test', role: 'academy_coach', name: 'AC', avatar_url: null },
    { id: 'coach', email: 'coach@example.test', role: 'coach', name: 'C', avatar_url: null },
  );
  const fb = (id: string, athlete: string, g: number) => ({
    id, athlete_id: athlete, garmin_activity_id: g, difficulty: 3, feel: 3, pain: true, pain_detail: 'knee',
    wants_feedback: true, comment: 'sore', coach_reply: null, coach_reply_at: null, coach_reply_by: null, reply_seen_at: null,
  });
  db.tables.workout_feedback.push(fb('fbT', 'trainee', 1), fb('fbO', 'other', 2));
});

const reply = async (feedbackId: string) => {
  const { POST } = await import('@/app/api/workout-feedback/reply/route');
  return POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ feedbackId, reply: 'well done' }) }));
};
const readOne = async (athleteId: string, activityId: number) => {
  const { GET } = await import('@/app/api/workout-feedback/route');
  return GET(new Request(`http://x/api/workout-feedback?athleteId=${athleteId}&activityId=${activityId}`));
};
const row = (id: string) => db.tables.workout_feedback.find((r) => r.id === id) as Record<string, unknown>;

describe('coach reply: an academy coach answers their own trainees only', () => {
  it('replies to their trainee', async () => {
    caller = as('ac', 'academy_coach');
    expect((await reply('fbT')).status).toBe(200);
    expect(row('fbT').coach_reply).toBe('well done');
    expect(pushes).toEqual(['trainee']);
  });
  it("another runner's feedback is a 404: nothing written, nobody pushed", async () => {
    caller = as('ac', 'academy_coach');
    expect((await reply('fbO')).status).toBe(404);
    expect(row('fbO').coach_reply).toBeNull();
    expect(pushes).toEqual([]);
  });
  it('a club coach still answers anyone', async () => {
    caller = as('coach', 'coach');
    expect((await reply('fbO')).status).toBe(200);
    expect(pushes).toEqual(['other']);
  });
});

describe('single feedback read: pain details stay in scope', () => {
  it("an academy coach reads their trainee's form", async () => {
    caller = as('ac', 'academy_coach');
    const r = await readOne('trainee', 1);
    expect(r.status).toBe(200);
    expect((await r.json()).existing.pain_detail).toBe('knee');
  });
  it("an academy coach cannot read another runner's pain details", async () => {
    caller = as('ac', 'academy_coach');
    const r = await readOne('other', 2);
    expect(r.status).toBe(403);
    expect(JSON.stringify(await r.json())).not.toContain('knee');
  });
  it('the runner and a club coach are unchanged', async () => {
    caller = as('other', 'runner');
    expect((await readOne('other', 2)).status).toBe(200);
    caller = as('coach', 'coach');
    expect((await readOne('other', 2)).status).toBe(200);
  });
});
