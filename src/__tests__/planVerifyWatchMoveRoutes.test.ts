import { beforeEach, describe, expect, it, vi } from 'vitest';

type Session = { ok: true; user: Record<string, unknown> } | { ok: false; status: number };
let session: Session = { ok: false, status: 401 };
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => session,
  authError: (a: { status: number }) => new Response(JSON.stringify({ error: 'auth' }), { status: a.status }),
}));

const planWatchStatus = vi.fn();
vi.mock('@/lib/plans/watch-status', () => ({ planWatchStatus: (...a: unknown[]) => planWatchStatus(...a) }));

const runMoveChecks = vi.fn();
vi.mock('@/lib/move/checks', () => ({ runMoveChecks: (...a: unknown[]) => runMoveChecks(...a) }));

let programRow: { data: unknown; error: unknown } = { data: null, error: null };
let planRow: { data: unknown; error: unknown } = { data: null, error: null };
const tablesRead: string[] = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      tablesRead.push(table);
      const res = () => (table === 'program_weeks' ? programRow : planRow);
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'order', 'limit']) chain[m] = () => chain;
      chain.maybeSingle = () => Promise.resolve(res());
      return chain;
    },
  }),
}));
vi.mock('@/lib/plans/verify/pdf-glyphs', () => ({ pdfGlyphs: vi.fn() }));
vi.mock('@/lib/plans/verify/compare', () => ({ verifyPlan: vi.fn() }));

import { GET as watchStatus } from '@/app/api/plans/watch-status/route';
import { POST as moveChecks } from '@/app/api/admin/move/checks/route';
import { GET as verify } from '@/app/api/plans/verify/route';

const PLAN_ID = '123e4567-e89b-12d3-a456-426614174000';
const get = (url: string) => new Request(`https://example.test${url}`);
const staff = { ok: true as const, user: { isStaff: true, isSuperUser: false, athleteId: 'a-1' } };
const member = { ok: true as const, user: { isStaff: false, isSuperUser: false, athleteId: 'a-2' } };

beforeEach(() => {
  session = { ok: false, status: 401 };
  planWatchStatus.mockReset();
  runMoveChecks.mockReset();
  programRow = { data: null, error: null };
  planRow = { data: null, error: null };
  tablesRead.length = 0;
});

describe('GET /api/plans/watch-status', () => {
  it('answers the auth error before reading anything', async () => {
    expect((await watchStatus(get(`/api/plans/watch-status?planId=${PLAN_ID}&weekStart=2026-12-13`))).status).toBe(401);
    expect(planWatchStatus).not.toHaveBeenCalled();
  });

  it('refuses a non-staff member', async () => {
    session = member;
    expect((await watchStatus(get(`/api/plans/watch-status?planId=${PLAN_ID}&weekStart=2026-12-13`))).status).toBe(403);
    expect(planWatchStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['no params', ''],
    ['bad plan id', '?planId=nope&weekStart=2026-12-13'],
    ['bad date', `?planId=${PLAN_ID}&weekStart=2026-13-45`],
    ['missing date', `?planId=${PLAN_ID}`],
  ])('400s on %s', async (_n, qs) => {
    session = staff;
    expect((await watchStatus(get(`/api/plans/watch-status${qs}`))).status).toBe(400);
    expect(planWatchStatus).not.toHaveBeenCalled();
  });

  it('returns the status for staff', async () => {
    session = staff;
    planWatchStatus.mockResolvedValue({ runners: [], noWatch: [], planDays: 5 });
    const res = await watchStatus(get(`/api/plans/watch-status?planId=${PLAN_ID}&weekStart=2026-12-13`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runners: [], noWatch: [], planDays: 5 });
    expect(planWatchStatus).toHaveBeenCalledWith(PLAN_ID, '2026-12-13');
  });

  it('500s without leaking the error text', async () => {
    session = staff;
    planWatchStatus.mockRejectedValue(new Error('secret db detail'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await watchStatus(get(`/api/plans/watch-status?planId=${PLAN_ID}&weekStart=2026-12-13`));
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});

describe('POST /api/admin/move/checks', () => {
  const post = () => new Request('https://example.test/api/admin/move/checks', { method: 'POST' });

  it('refuses staff who are not the super user', async () => {
    session = staff;
    expect((await moveChecks(post())).status).toBe(403);
    expect(runMoveChecks).not.toHaveBeenCalled();
  });

  it('runs the suite for the super user and reads no host from a malformed token', async () => {
    session = { ok: true, user: { isStaff: true, isSuperUser: true, athleteId: 'owner' } };
    runMoveChecks.mockResolvedValue([{ name: 'x', ok: true }]);
    const res = await moveChecks(new Request('https://example.test/x', { method: 'POST', headers: { authorization: 'Bearer not-a-jwt' } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.results).toEqual([{ name: 'x', ok: true }]);
    expect(typeof body.ms).toBe('number');
    expect(runMoveChecks).toHaveBeenCalledWith({ athleteId: 'owner', tokenIssHost: null });
  });

  it('passes the issuer host of the bearer token', async () => {
    session = { ok: true, user: { isStaff: true, isSuperUser: true, athleteId: 'owner' } };
    runMoveChecks.mockResolvedValue([]);
    const payload = Buffer.from(JSON.stringify({ iss: 'https://proj.example.test/auth/v1' })).toString('base64url');
    await moveChecks(new Request('https://example.test/x', { method: 'POST', headers: { authorization: `Bearer h.${payload}.s` } }));
    expect(runMoveChecks).toHaveBeenCalledWith({ athleteId: 'owner', tokenIssHost: 'proj.example.test' });
  });
});

describe('GET /api/plans/verify (guards)', () => {
  it('401s without a session, 403s a member, 400s a bad week', async () => {
    expect((await verify(get('/api/plans/verify?week=2026-12-13'))).status).toBe(401);
    session = member;
    expect((await verify(get('/api/plans/verify?week=2026-12-13'))).status).toBe(403);
    session = staff;
    expect((await verify(get('/api/plans/verify?week=tomorrow'))).status).toBe(400);
    expect(tablesRead).toEqual([]);
  });

  it('404s no_pdf when the week has no program PDF, no_plan when it has no saved plan', async () => {
    session = staff;
    let res = await verify(get('/api/plans/verify?week=2026-12-13'));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('no_pdf');
    programRow = { data: { training_pdf_url: '/missing-for-test.pdf' }, error: null };
    res = await verify(get('/api/plans/verify?week=2026-12-13'));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('no_plan');
  });

  it('500s on a database error without leaking it', async () => {
    session = staff;
    programRow = { data: null, error: new Error('secret db detail') };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await verify(get('/api/plans/verify?week=2026-12-13'));
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});
