import { describe, it, expect, vi, beforeEach } from 'vitest';

const resolveVerifiedCaller = vi.fn();
const mayActFor = vi.fn();

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (...a: unknown[]) => resolveVerifiedCaller(...a),
  mayActFor: (...a: unknown[]) => mayActFor(...a),
}));
vi.mock('@/lib/encryption', () => ({ encrypt: vi.fn(() => 'enc') }));
vi.mock('@/lib/onboarding/events', () => ({ deviceFromUa: vi.fn(), recordOnbEvent: vi.fn() }));
vi.mock('@/lib/watch/reconnect', () => ({ sendWaitingAfterReconnect: vi.fn(), withinMs: vi.fn() }));

import { resolveGarminTarget } from '@/lib/garmin/store-auth';

/** Chainable supabase stub; maybeSingle yields `row`. */
const db = (row: unknown) => {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'order', 'limit']) c[m] = () => c;
  c.maybeSingle = async () => ({ data: row, error: null });
  return { from: () => c } as never;
};

const req = (auth = true) => new Request('http://x/api', { method: 'POST', headers: auth ? { authorization: 'Bearer t' } : {} });
const status = (r: { denied: Response } | { target: unknown }) => ('denied' in r ? r.denied.status : 0);

beforeEach(() => {
  vi.clearAllMocks();
  mayActFor.mockReturnValue(true);
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'me', email: 'me@example.test' } });
});

describe('resolveGarminTarget', () => {
  it('door 1: a valid invite token names its row, no session needed', async () => {
    const r = await resolveGarminTarget(req(false), db({ id: 'row1' }), { inviteToken: 'tok' });
    expect(r).toEqual({ target: { athleteId: 'row1' } });
    expect(resolveVerifiedCaller).not.toHaveBeenCalled();
  });

  it('door 1: an unknown token is 404', async () => {
    expect(status(await resolveGarminTarget(req(false), db(null), { inviteToken: 'bad' }))).toBe(404);
  });

  it('door 1: a token that was not read is a 500, not an invalid link', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq']) c[m] = () => c;
    c.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    const r = await resolveGarminTarget(req(false), { from: () => c } as never, { inviteToken: 'tok' });
    expect(status(r)).toBe(500);
    expect(resolveVerifiedCaller).not.toHaveBeenCalled(); // and no other door is tried
  });

  it('no token and no bearer is 401', async () => {
    expect(status(await resolveGarminTarget(req(false), db(null), {}))).toBe(401);
  });

  it('passes through the verifier refusal', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: null });
    expect(status(await resolveGarminTarget(req(), db(null), {}))).toBe(401);
  });

  it('door 2: defaults to the caller\'s own row', async () => {
    expect(await resolveGarminTarget(req(), db(null), {})).toEqual({ target: { athleteId: 'me' } });
  });

  it('door 2: an athleteId the caller may not act for is 403', async () => {
    mayActFor.mockReturnValue(false);
    expect(status(await resolveGarminTarget(req(), db(null), { athleteId: 'other' }))).toBe(403);
  });

  it('door 3: another address than the verified one is 403 and never looks the row up', async () => {
    const from = vi.fn();
    const r = await resolveGarminTarget(req(), { from } as never, { signupEmail: 'someone@example.test' });
    expect(status(r)).toBe(403);
    expect(from).not.toHaveBeenCalled();
  });

  it('door 3: own address (case/space-insensitive) on a pending row targets it', async () => {
    const r = await resolveGarminTarget(req(), db({ id: 'pending1', status: 'pending' }), { signupEmail: '  ME@Example.test ' });
    expect(r).toEqual({ target: { athleteId: 'pending1' } });
  });

  it('door 3: an active row falls through to door 2 (caller\'s own session row)', async () => {
    const r = await resolveGarminTarget(req(), db({ id: 'active1', status: 'active' }), { signupEmail: 'me@example.test' });
    expect(r).toEqual({ target: { athleteId: 'me' } });
  });

  it('door 3: no row and no linked session is 404 account_not_found', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: null, email: 'me@example.test' } });
    const r = await resolveGarminTarget(req(), db(null), { signupEmail: 'me@example.test' });
    expect(status(r)).toBe(404);
  });

  it('door 3 is skipped when an athleteId is named (door 2 decides)', async () => {
    mayActFor.mockReturnValue(false);
    const r = await resolveGarminTarget(req(), db({ id: 'pending1', status: 'pending' }), { signupEmail: 'me@example.test', athleteId: 'x' });
    expect(status(r)).toBe(403);
  });

  it('staff naming somebody else: marked, so the staff phone\'s time zone is not taken for the runner\'s', async () => {
    expect(await resolveGarminTarget(req(), db({ status: 'active' }), { athleteId: 'other' })).toEqual({ target: { athleteId: 'other', forOther: true } });
    expect(await resolveGarminTarget(req(), db({ status: 'active' }), { athleteId: 'me' })).toEqual({ target: { athleteId: 'me' } });
  });
});
