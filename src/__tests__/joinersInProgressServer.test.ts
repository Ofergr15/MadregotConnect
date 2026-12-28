import { describe, it, expect, vi, beforeEach } from 'vitest';

const loadJourney = vi.fn();
const youthIds = vi.fn();
const nudgeOne = vi.fn();
const resendJoinLink = vi.fn();

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: vi.fn() }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: vi.fn(), enablementRows: vi.fn() }));
vi.mock('@/lib/youth/world', () => ({ youthAthleteIds: (...a: unknown[]) => youthIds(...a) }));
vi.mock('@/lib/onboarding/journey-load', () => ({ loadOnboardingJourney: (...a: unknown[]) => loadJourney(...a) }));
vi.mock('@/lib/admin/entry-nudge', () => ({ nudgeOne: (...a: unknown[]) => nudgeOne(...a) }));
vi.mock('@/lib/admin/join-link-resend', () => ({ resendJoinLink: (...a: unknown[]) => resendJoinLink(...a) }));

import { remindedToday, remindJoiner, loadInProgress } from '@/lib/onboarding/in-progress-server';

type Res = { data: unknown[] | null; error: unknown };

/** A chainable stub: every builder method returns itself, awaiting it yields the canned result. */
function fakeDb(byTable: Record<string, Res>) {
  return {
    from(table: string) {
      const res = byTable[table] ?? { data: [], error: null };
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'gte', 'order', 'range']) chain[m] = () => chain;
      chain.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res).then(ok, bad);
      return chain;
    },
  } as never;
}

const person = (over: Record<string, unknown> = {}) => ({
  key: 'a1', lane: 'club', name: 'Test Runner', athleteId: 'a1', requestId: null, source: null,
  startedAt: '2026-12-01T00:00:00Z', at: 'installed', owner: null, waitingSince: '2026-12-01T00:00:00Z',
  waitingHours: 10, stuck: false, reached: {}, sent: [], ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  youthIds.mockResolvedValue({ ids: new Set<string>(), failed: false });
});

const NOW = new Date('2026-12-17T10:00:00Z');
const caller = { isSuperUser: false } as never;

describe('remindedToday', () => {
  it('collects athletes from pushes and entry_nudge mails, requests from approval mails', async () => {
    const db = fakeDb({
      scheduled_notifications: { data: [{ audience_id: 'a1' }, { audience_id: null }], error: null },
      email_log: {
        data: [
          { athlete_id: 'a2', signup_request_id: null, template: 'entry_nudge' },
          { athlete_id: null, signup_request_id: 'r1', template: 'registration_approved' },
          { athlete_id: 'a3', signup_request_id: null, template: 'registration_approved' },
        ],
        error: null,
      },
    });
    const r = await remindedToday(db, NOW);
    expect([...r.athletes].sort()).toEqual(['a1', 'a2']);
    expect([...r.requests]).toEqual(['r1']);
  });

  it('throws when either log cannot be read', async () => {
    const db = fakeDb({ email_log: { data: null, error: { message: 'x' } } });
    await expect(remindedToday(db, NOW)).rejects.toThrow('reminder log read failed');
  });
});

describe('remindJoiner', () => {
  const setup = (people: unknown[]) => loadJourney.mockResolvedValue({ journey: { club: { people } } });

  it('503s when the youth list is unknown', async () => {
    setup([person()]);
    youthIds.mockResolvedValue({ ids: new Set(), failed: true });
    expect(await remindJoiner(fakeDb({}), caller, 'a1', NOW)).toEqual({ ok: false, status: 503, code: 'youth_unknown' });
  });

  it('404s for a key that is not on the way in', async () => {
    setup([person({ at: null })]);
    expect(await remindJoiner(fakeDb({}), caller, 'a1', NOW)).toMatchObject({ status: 404, code: 'not_in_progress' });
    expect(await remindJoiner(fakeDb({}), caller, 'nobody', NOW)).toMatchObject({ status: 404 });
  });

  it('409s at the approve step (nothing to send)', async () => {
    setup([person({ at: 'requested' })]);
    expect(await remindJoiner(fakeDb({}), caller, 'a1', NOW)).toMatchObject({ status: 409, code: 'nothing_to_send' });
  });

  it('429s when already reminded today', async () => {
    setup([person()]);
    const db = fakeDb({ scheduled_notifications: { data: [{ audience_id: 'a1' }], error: null } });
    expect(await remindJoiner(db, caller, 'a1', NOW)).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(nudgeOne).not.toHaveBeenCalled();
  });

  it('nudges an installed athlete and reports their world', async () => {
    setup([person()]);
    youthIds.mockResolvedValue({ ids: new Set(['a1']), failed: false });
    nudgeOne.mockResolvedValue({ found: true, reachable: true, emailed: false });
    expect(await remindJoiner(fakeDb({}), caller, 'a1', NOW)).toEqual({
      ok: true, reminder: 'entry_nudge', world: 'youth', reachable: true, emailed: false,
    });
  });

  it('resends the join link at the link stage, and 409s when it is not approved', async () => {
    setup([person({ key: 'req:r1', athleteId: null, requestId: 'r1', at: 'link' })]);
    resendJoinLink.mockResolvedValueOnce({ found: true, approved: true, emailed: true });
    expect(await remindJoiner(fakeDb({}), caller, 'req:r1', NOW)).toMatchObject({ ok: true, reminder: 'join_link', emailed: true });
    resendJoinLink.mockResolvedValueOnce({ found: true, approved: false, emailed: false });
    expect(await remindJoiner(fakeDb({}), caller, 'req:r1', NOW)).toMatchObject({ status: 409 });
  });

  it('404s when the nudge target vanished', async () => {
    setup([person()]);
    nudgeOne.mockResolvedValue({ found: false });
    expect(await remindJoiner(fakeDb({}), caller, 'a1', NOW)).toMatchObject({ status: 404, code: 'not_in_progress' });
  });
});

describe('loadInProgress', () => {
  it('is null when the youth read failed, and a board otherwise', async () => {
    loadJourney.mockResolvedValue({ journey: { club: { people: [person()] } } });
    youthIds.mockResolvedValueOnce({ ids: new Set(), failed: true });
    expect(await loadInProgress(fakeDb({}), NOW)).toBeNull();
    const board = await loadInProgress(fakeDb({}), NOW);
    expect(board?.total).toBe(1);
  });
});
