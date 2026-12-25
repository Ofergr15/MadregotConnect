// Two coaches of one trainee, the form open at both: the second is asked and nothing is written over the first unseen.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const DAY = '2026-12-21';
const schema = {
  academy_workout_feedback: ['id', 'athlete_id', 'workout_date', 'activity_id', 'author_id', 'execution', 'effort', 'action', 'lap_comments', 'note', 'rendered', 'metric', 'sent_at', 'updated_at'],
  athletes: ['id', 'name'],
};
const theirs = { id: 'f1', athlete_id: 'a1', workout_date: DAY, activity_id: 'm', author_id: 'c2', execution: ['on_plan'], effort: 'right', action: 'keep', lap_comments: [], note: 'שלה', rendered: 'שלה', metric: null, sent_at: '2026-12-21T10:00:00+00:00', updated_at: null };
let db = createMemoryDb({ schema });
const notify = vi.hoisted(() => vi.fn(async () => {}));
const post = vi.hoisted(() => vi.fn(async () => ({ posted: true, updated: true })));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'c1', isStaff: true } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'c1', isStaff: true } }), mayActFor: () => true }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async () => true }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => ({}) }));
vi.mock('@/lib/academy/thread-server', () => ({ postAcademyFeedback: post }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify }));

const { POST } = await import('@/app/api/academy/feedback/route');
const send = (extra: Record<string, unknown> = {}) => POST(new Request('http://x/api/academy/feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: 'a1', date: DAY, activityId: 'm', execution: ['on_plan'], effort: 'right', action: 'keep', note: 'שלי', ...extra }),
}));
const held = () => db.tables.academy_workout_feedback;
const seed = (row: Record<string, unknown> = theirs) => {
  db = createMemoryDb({ schema });
  db.tables.academy_workout_feedback.push({ ...row });
  db.tables.athletes.push({ id: 'c2', name: 'רינה' });
};

beforeEach(() => { seed(); notify.mockClear(); post.mockClear(); });

it.each([['none was there', null], ['an earlier one was there', '2026-12-21T09:00:00.000Z']])('409 with their review and nothing written: %s', async (_n, sentAt) => {
  const r = await send({ sentAt });
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ code: 'newer_review', feedback: { note: 'שלה', authorId: 'c2', mentorName: 'רינה', sentAt: theirs.sent_at } });
  expect(held()).toEqual([theirs]);
  expect(post).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it('having seen it, the coach replaces it', async () => {
  expect((await send({ sentAt: theirs.sent_at })).status).toBe(200);
  expect(held()).toHaveLength(1);
  expect(held()[0]).toMatchObject({ note: 'שלי', author_id: 'c1' });
});

it('without the field: as before', async () => {
  expect((await send()).status).toBe(200);
  expect(held()[0]).toMatchObject({ note: 'שלי', author_id: 'c1' });
});

it('their own newer review, or another run\'s, is no reason to ask', async () => {
  seed({ ...theirs, author_id: 'c1' });
  expect((await send({ sentAt: null })).status).toBe(200);
  seed({ ...theirs, activity_id: 'e' });
  expect((await send({ sentAt: null })).status).toBe(200);
  expect(held()).toHaveLength(2);
});

it('a time that is not one is refused', async () => {
  expect((await send({ sentAt: 'yesterday' })).status).toBe(400);
  expect(held()).toEqual([theirs]);
});
