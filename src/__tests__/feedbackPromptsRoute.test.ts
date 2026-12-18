import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * GET /api/feedback-prompts — the caller's own open "how did it feel" prompts.
 * Synthetic rows only. Open = unanswered, undismissed, younger than 7 days, mode != 'none'.
 */

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';

let db: ReturnType<typeof createMemoryDb>;
const flag = { on: true };
const callerRef: { athleteId: string | null } = { athleteId: ME };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flag.on }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => {
    if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: null };
    return { denied: null, caller: { athleteId: callerRef.athleteId } };
  },
}));

const { GET } = await import('@/app/api/feedback-prompts/route');

const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();
const call = (auth = true) => GET(new Request('http://x/api/feedback-prompts', { headers: auth ? { authorization: 'Bearer t' } : {} }));

beforeEach(() => {
  flag.on = true;
  callerRef.athleteId = ME;
  db = createMemoryDb({
    schema: { feedback_prompts: ['activity_id', 'athlete_id', 'mode', 'planned_kind', 'created_at', 'answered_at', 'dismissed_at'] },
  });
  db.tables.feedback_prompts.push(
    { activity_id: 'run-new', athlete_id: ME, mode: 'card', planned_kind: 'tempo', created_at: ago(1), answered_at: null, dismissed_at: null },
    { activity_id: 'run-old', athlete_id: ME, mode: 'quiet', planned_kind: null, created_at: ago(3), answered_at: null, dismissed_at: null },
    { activity_id: 'run-stale', athlete_id: ME, mode: 'card', planned_kind: null, created_at: ago(9), answered_at: null, dismissed_at: null },
    { activity_id: 'run-answered', athlete_id: ME, mode: 'card', planned_kind: null, created_at: ago(1), answered_at: ago(0), dismissed_at: null },
    { activity_id: 'run-dismissed', athlete_id: ME, mode: 'card', planned_kind: null, created_at: ago(1), answered_at: null, dismissed_at: ago(0) },
    { activity_id: 'run-none', athlete_id: ME, mode: 'none', planned_kind: null, created_at: ago(1), answered_at: null, dismissed_at: null },
    { activity_id: 'run-theirs', athlete_id: OTHER, mode: 'card', planned_kind: null, created_at: ago(1), answered_at: null, dismissed_at: null },
  );
});

describe('GET /api/feedback-prompts', () => {
  it('refuses a request without a session', async () => {
    expect((await call(false)).status).toBe(401);
  });

  it('returns only the caller\'s open prompts, newest first, in camelCase', async () => {
    const body = await (await call()).json();
    expect(body.enabled).toBe(true);
    expect(body.prompts.map((p: any) => p.activityId)).toEqual(['run-new', 'run-old']);
    expect(body.prompts[0]).toMatchObject({ mode: 'card', plannedKind: 'tempo' });
    expect(body.prompts[1].plannedKind).toBeNull();
  });

  it('answers disabled with no prompts when the flag is off', async () => {
    flag.on = false;
    expect(await (await call()).json()).toEqual({ enabled: false, prompts: [] });
  });

  it('answers disabled for a session with no athlete row', async () => {
    callerRef.athleteId = null;
    expect(await (await call()).json()).toEqual({ enabled: false, prompts: [] });
  });

  it('degrades to an empty list, not an error, when the table is missing', async () => {
    delete (db.tables as any).feedback_prompts;
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true, prompts: [] });
  });
});
