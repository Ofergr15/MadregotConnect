import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/admin/club-numbers — answers from the kept snapshot, recomputes on ?fresh=1 or when
 * there is none, refuses an unknown window (400) and a caller who may not view (403).
 * Synthetic data only.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: vi.fn().mockResolvedValue(false) }));

const after = vi.fn();
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => after(fn) }));

const loadClubNumbers = vi.fn();
const loadClubMonthly = vi.fn();
vi.mock('@/lib/club-numbers/server', () => ({
  loadClubNumbers: (...a: unknown[]) => loadClubNumbers(...a),
  loadClubMonthly: (...a: unknown[]) => loadClubMonthly(...a),
}));

const mayViewNumbers = vi.fn();
const readSnapshot = vi.fn();
const writeSnapshot = vi.fn();
vi.mock('@/lib/club-numbers/access', async (orig) => ({
  ...(await orig<typeof import('@/lib/club-numbers/access')>()),
  mayViewNumbers: (...a: unknown[]) => mayViewNumbers(...a),
  readSnapshot: (...a: unknown[]) => readSnapshot(...a),
  writeSnapshot: (...a: unknown[]) => writeSnapshot(...a),
  clubManagers: vi.fn().mockResolvedValue([]),
  isClubAdmin: () => false,
}));

const { GET } = await import('@/app/api/admin/club-numbers/route');
const get = (qs = '') => GET(new Request(`http://x/api/admin/club-numbers${qs}`));

beforeEach(() => {
  vi.clearAllMocks();
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1', role: 'admin' } });
  mayViewNumbers.mockResolvedValue(true);
  readSnapshot.mockResolvedValue(null);
  writeSnapshot.mockResolvedValue(undefined);
  loadClubNumbers.mockResolvedValue({ runners: 7 });
  loadClubMonthly.mockResolvedValue({ months: [] });
});

describe('GET /api/admin/club-numbers', () => {
  it('returns the gate\'s answer when there is no verified caller', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('no', { status: 401 }), caller: null });
    expect((await get()).status).toBe(401);
    expect(loadClubNumbers).not.toHaveBeenCalled();
  });

  it('is 400 for an unknown window, before anything is read', async () => {
    const res = await get('?window=7d');
    expect(res.status).toBe(400);
    expect(mayViewNumbers).not.toHaveBeenCalled();
  });

  it('is 403 for a caller who may not view the numbers', async () => {
    mayViewNumbers.mockResolvedValue(false);
    expect((await get()).status).toBe(403);
    expect(loadClubNumbers).not.toHaveBeenCalled();
  });

  it('computes and stores the numbers when no snapshot exists', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).runners).toBe(7);
    expect(writeSnapshot).toHaveBeenCalledTimes(1);
  });

  it('serves a fresh snapshot without recomputing, and recomputes on ?fresh=1', async () => {
    readSnapshot.mockResolvedValue({ at: Date.now(), body: { runners: 3 } });
    expect((await (await get()).json()).runners).toBe(3);
    expect(loadClubNumbers).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    expect((await (await get('?fresh=1')).json()).runners).toBe(7);
  });

  it('serves a stale snapshot at once and refreshes after the reply', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T10:00:00Z') });
    try {
      readSnapshot.mockResolvedValue({ at: Date.parse('2026-12-14T10:00:00Z'), body: { runners: 3 } });
      expect((await (await get()).json()).runners).toBe(3);
      expect(after).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  describe('at 00:30 on 1 January', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T22:30:00Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    it.each(['3m', '12m', 'ytd', 'all'])("the %s copy kept in December is not this month's answer", async (w) => {
      readSnapshot.mockResolvedValue({ at: Date.parse('2026-12-31T21:50:00Z'), body: { months: ['2026-12'], to: '2026-12-31' } });
      loadClubMonthly.mockResolvedValue({ months: ['2027-01'], to: '2027-01-01' });
      expect((await (await get(`?window=${w}`)).json()).months).toEqual(['2027-01']);
      expect(writeSnapshot).toHaveBeenCalledTimes(1);
    });

    it('nor is one worked out before midnight and kept just after it', async () => {
      readSnapshot.mockResolvedValue({ at: Date.parse('2026-12-31T22:00:05Z'), body: { runners: 3, today: '2026-12-31' } });
      expect((await (await get()).json()).runners).toBe(7);
    });

    it('one kept since midnight is served', async () => {
      readSnapshot.mockResolvedValue({ at: Date.parse('2026-12-31T22:20:00Z'), body: { months: ['2027-01'], to: '2027-01-01' } });
      expect((await (await get('?window=ytd')).json()).months).toEqual(['2027-01']);
      expect(loadClubMonthly).not.toHaveBeenCalled();
    });
  });

  it('uses the monthly loader for a valid window', async () => {
    const res = await get('?window=3m');
    expect(res.status).toBe(200);
    expect(loadClubMonthly).toHaveBeenCalledTimes(1);
    expect(loadClubNumbers).not.toHaveBeenCalled();
  });

  it('is 500 when the load throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    loadClubNumbers.mockRejectedValue(new Error('boom'));
    expect((await get()).status).toBe(500);
    spy.mockRestore();
  });
});
