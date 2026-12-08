import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * docs/security/unauthenticated-writes-2026-12-02.md — the five routes closed that day:
 * each answered a caller with NO session. Anonymous → 401 (or 403 for a member on a
 * staff route), the legit signed-in caller → unchanged.
 *   GET /api/academy/benchmarks   → member (pinned in academyBenchmarksRoute.test.ts too)
 *   GET /api/plans/training       → member
 *   GET /api/plans/nutrition      → member
 *   GET /api/academy/workouts     → staff, like its POST/DELETE
 *   GET /api/surveys/[id]         → still session-less by design, but never `created_by` (a staff email)
 */

const h = vi.hoisted(() => ({
  session: null as null | { isStaff: boolean; athleteId: string; email: string },
}));

const unauthorized = () => NextResponse.json({ error: 'unauthorized' }, { status: 401 });

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (h.session ? { ok: true, user: h.session } : { ok: false, status: 401, error: 'unauthorized' }),
  authError: () => unauthorized(),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (h.session
    ? { denied: null, caller: { isStaff: h.session.isStaff, isSuperUser: false, athleteId: h.session.athleteId, email: h.session.email } }
    : { denied: unauthorized(), caller: null }),
  requireMember: async () => (h.session ? null : unauthorized()),
}));
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }),
  isTestCaller: async () => false,
}));

const SURVEY = { id: 's', question_he: 'q', options_he: ['a', 'b'], anonymous: false, created_by: 'coach@club.example', audience: null };
const TABLES: Record<string, Array<Record<string, unknown>>> = {
  plans: [{ id: 'p1', name: 'Plan', type: 'training' }],
  academy_workouts: [{ id: 'w1', name: 'Tempo', workout: {}, created_at: '2026-12-01' }],
  benchmark_results: [{ id: 'r1', test_name: '2000m', athlete_name: 'Dor', athlete_id: 'a1', time_seconds: 400, status: 'approved' }],
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const done = () => Promise.resolve({ data: TABLES[table] ?? [], error: null });
      for (const k of ['select', 'eq', 'order', 'in', 'is', 'limit', 'ilike']) q[k] = () => q;
      q.maybeSingle = async () => ({ data: table === 'surveys' ? SURVEY : null, error: null });
      q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => done().then(res, rej);
      return q;
    },
  }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));

const benchmarks = await import('@/app/api/academy/benchmarks/route');
const training = await import('@/app/api/plans/training/route');
const nutrition = await import('@/app/api/plans/nutrition/route');
const workouts = await import('@/app/api/academy/workouts/route');
const survey = await import('@/app/api/surveys/[id]/route');

const req = (path: string) => new Request(`http://x${path}`);
const anonymous = () => { h.session = null; };
const member = () => { h.session = { isStaff: false, athleteId: 'a1', email: 'runner@x' }; };
const staff = () => { h.session = { isStaff: true, athleteId: 'c1', email: 'coach@x' }; };

beforeEach(anonymous);

describe('GET /api/academy/benchmarks — members only', () => {
  it('anonymous → 401', async () => {
    expect((await benchmarks.GET(req('/api/academy/benchmarks'))).status).toBe(401);
  });
  it('a member still reads the approved board', async () => {
    member();
    const res = await benchmarks.GET(req('/api/academy/benchmarks'));
    expect(res.status).toBe(200);
    expect((await res.json()).results.map((r: { id: string }) => r.id)).toEqual(['r1']);
  });
});

describe('GET /api/plans/training and /api/plans/nutrition — members only', () => {
  for (const [name, mod] of [['training', training], ['nutrition', nutrition]] as const) {
    it(`${name}: anonymous → 401`, async () => {
      expect((await mod.GET(req(`/api/plans/${name}`))).status).toBe(401);
    });
    it(`${name}: a member is unchanged`, async () => {
      member();
      const res = await mod.GET(req(`/api/plans/${name}`));
      expect(res.status).toBe(200);
      expect((await res.json()).plans).toHaveLength(1);
    });
  }
});

describe('GET /api/academy/workouts — staff, like its writes', () => {
  it('anonymous → 401', async () => {
    expect((await workouts.GET(req('/api/academy/workouts'))).status).toBe(401);
  });
  it('a runner → 403', async () => {
    member();
    expect((await workouts.GET(req('/api/academy/workouts'))).status).toBe(403);
  });
  it('staff (the composer) are unchanged', async () => {
    staff();
    const res = await workouts.GET(req('/api/academy/workouts'));
    expect(res.status).toBe(200);
    expect((await res.json()).workouts).toHaveLength(1);
  });
});

describe('GET /api/surveys/[id] — never the author\'s email', () => {
  const params = { params: Promise.resolve({ id: 's' }) };
  const get = (q = '') => survey.GET({ nextUrl: new URL(`http://x/api/surveys/s${q}`), headers: new Headers() } as never, params);

  it('anonymous still gets the survey (opened from a push), without created_by', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.survey.question_he).toBe('q');
    expect(body.survey).not.toHaveProperty('created_by');
    expect(JSON.stringify(body)).not.toContain('coach@club.example');
  });

  it('a signed-in member gets the same survey, without created_by', async () => {
    member();
    const body = await (await get('?athleteId=a1')).json();
    expect(body.survey.options_he).toEqual(['a', 'b']);
    expect(body.survey).not.toHaveProperty('created_by');
  });
});
