import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * DELETE /api/workout-feedback/[id] — a runner withdraws their own feedback (soft: the row stays,
 * `withdrawn_at` is stamped). Synthetic rows only.
 */

const ME = 'bbbbbbbb-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';

let db: ReturnType<typeof createMemoryDb>;
const callerRef: { athleteId: string | null; viewingAsBy?: string } = { athleteId: ME };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => {
    if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: null };
    return { denied: null, caller: { ...callerRef } };
  },
}));

const { DELETE } = await import('@/app/api/workout-feedback/[id]/route');

const call = (id: string, auth = true) =>
  DELETE(new Request(`http://x/api/workout-feedback/${id}`, { method: 'DELETE', headers: auth ? { authorization: 'Bearer t' } : {} }), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  callerRef.athleteId = ME;
  delete callerRef.viewingAsBy;
  db = createMemoryDb({ schema: { workout_feedback: ['id', 'athlete_id', 'withdrawn_at'] } });
  db.tables.workout_feedback.push(
    { id: 'fb-mine', athlete_id: ME, withdrawn_at: null },
    { id: 'fb-theirs', athlete_id: OTHER, withdrawn_at: null },
  );
});

describe('DELETE /api/workout-feedback/[id]', () => {
  it('refuses a request without a session', async () => {
    expect((await call('fb-mine', false)).status).toBe(401);
  });

  it('stamps withdrawn_at on the caller\'s own row and keeps the row', async () => {
    const res = await call('fb-mine');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe('fb-mine');
    const row = db.tables.workout_feedback.find((r) => r.id === 'fb-mine')!;
    expect(row.withdrawn_at).toBe(body.withdrawnAt);
    expect(db.tables.workout_feedback).toHaveLength(2);
  });

  it('is 404 for an unknown id', async () => {
    expect((await call('fb-missing')).status).toBe(404);
  });

  it('is 403 for someone else\'s row and leaves it untouched', async () => {
    expect((await call('fb-theirs')).status).toBe(403);
    expect(db.tables.workout_feedback.find((r) => r.id === 'fb-theirs')!.withdrawn_at).toBeNull();
  });

  it('is 403 for a session with no athlete row', async () => {
    callerRef.athleteId = null;
    expect((await call('fb-mine')).status).toBe(403);
  });

  it('is read-only while an admin views as the runner', async () => {
    callerRef.viewingAsBy = 'admin-1';
    expect((await call('fb-mine')).status).toBe(403);
    expect(db.tables.workout_feedback.find((r) => r.id === 'fb-mine')!.withdrawn_at).toBeNull();
  });

  it('answers 503 migration_pending when migration 191 is not applied', async () => {
    // Column absent from the schema → the update fails with 42703, like prod before the paste.
    db = createMemoryDb({ schema: { workout_feedback: ['id', 'athlete_id'] } });
    db.tables.workout_feedback.push({ id: 'fb-mine', athlete_id: ME });
    const res = await call('fb-mine');
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('migration_pending');
  });
});
