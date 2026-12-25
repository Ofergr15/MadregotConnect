import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/stories/annual — pins the contract the native app (AnnualStoryModel.swift,
 * Sentry MADREGOT-IOS-1E) and the PWA (BirthdayYearCard.tsx AnnualStoryCard) read:
 * caller-only (no athleteId parameter is honoured, staff included), 401 for no session,
 * 404 `{allowed:false}` outside the Dec 31 – Jan 31 window / gate closed / under the
 * minimum, and 200 `{allowed, preview, tester, viewingAs, period, story}` otherwise.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

const storyAccess = vi.fn();
vi.mock('@/lib/stories/access', () => ({
  defaultAccessDeps: () => ({}),
  storyAccess: (...a: unknown[]) => storyAccess(...a),
}));

const loadAnnualStory = vi.fn();
vi.mock('@/lib/birthday-year/server', () => ({
  loadAnnualStory: (...a: unknown[]) => loadAnnualStory(...a),
}));

const youthAthleteIds = vi.fn(async (..._a: unknown[]) => ({ ids: new Set<string>(), failed: false }));
vi.mock('@/lib/youth/world', () => ({ youthAthleteIds: (...a: unknown[]) => youthAthleteIds(...a) }));

import { GET } from '@/app/api/stories/annual/route';

const req = (q = '') => new Request(`https://example.test/api/stories/annual${q}`);
const member = { athleteId: 'a-1', role: 'runner', roles: [], isSuperUser: false, isStaff: false };
const staff = { athleteId: 's-1', role: 'admin', roles: [], isSuperUser: false, isStaff: true };

const story = (athleteId: string) => ({
  athleteId,
  name: 'Dana',
  avatarUrl: null,
  birthday: '2026-12-31',
  gender: null,
  stats: { from: '2026-01-01', to: '2026-12-31', km: 900, runs: 120, runDates: [] },
  config: {},
});

const open = { allowed: true, preview: false, tester: false, settings: { min_runs: 10 }, instance: null };

describe('GET /api/stories/annual', () => {
  beforeEach(() => {
    resolveVerifiedCaller.mockReset();
    storyAccess.mockReset();
    loadAnnualStory.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T18:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('passes the 401 through for a signed-out caller and reads nothing', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: null });
    expect((await GET(req())).status).toBe(401);
    expect(storyAccess).not.toHaveBeenCalled();
    expect(loadAnnualStory).not.toHaveBeenCalled();
  });

  it('answers 404 for a session with no athlete row', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { ...staff, athleteId: null } });
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ allowed: false, error: 'not found' });
  });

  it('returns the member their own story with every key the app decodes', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: member });
    storyAccess.mockResolvedValue(open);
    loadAnnualStory.mockImplementation(async (_db: unknown, id: string) => story(id));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['allowed', 'period', 'preview', 'story', 'tester', 'viewingAs']);
    expect(body).toMatchObject({ allowed: true, preview: false, tester: false, viewingAs: false, period: '2026-12-31' });
    expect(body.story).toMatchObject({ athleteId: 'a-1', name: 'Dana', birthday: '2026-12-31' });
    expect(storyAccess).toHaveBeenCalledWith('annual', expect.objectContaining({ viewerId: 'a-1', ownerId: 'a-1', isAdmin: false, period: '2026-12-31' }), {});
    expect(loadAnnualStory).toHaveBeenCalledWith({}, 'a-1', 2026, '2026-12-31');
  });

  it("ignores an athleteId parameter: a member never reads another member's story", async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: member });
    storyAccess.mockResolvedValue(open);
    loadAnnualStory.mockImplementation(async (_db: unknown, id: string) => story(id));
    const res = await GET(req('?athleteId=a-2&year=2025'));
    expect((await res.json()).story.athleteId).toBe('a-1');
    expect(loadAnnualStory).toHaveBeenCalledWith({}, 'a-1', 2026, '2026-12-31');
    expect(storyAccess.mock.calls[0][1]).toMatchObject({ viewerId: 'a-1', ownerId: 'a-1' });
  });

  it('staff get their own story too (admin flag passed for the preview), never somebody else\'s', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { ...staff, viewingAsBy: 'owner-1' } });
    storyAccess.mockResolvedValue({ ...open, preview: true, tester: true });
    loadAnnualStory.mockImplementation(async (_db: unknown, id: string) => story(id));
    const body = await (await GET(req('?athleteId=a-1'))).json();
    expect(body).toMatchObject({ allowed: true, preview: true, tester: true, viewingAs: true });
    expect(body.story.athleteId).toBe('s-1');
    expect(storyAccess.mock.calls[0][1]).toMatchObject({ viewerId: 's-1', ownerId: 's-1', isAdmin: true });
  });

  it('answers 404 when the story is closed to the caller (outside the window, gate off, opted out)', async () => {
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: member });
    storyAccess.mockResolvedValue({ allowed: false });
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ allowed: false, error: 'not found' });
    expect(storyAccess.mock.calls[0][1]).toMatchObject({ period: null });
    expect(loadAnnualStory).not.toHaveBeenCalled();
  });

  it('answers 404 under the minimum runs unless it is a preview', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: member });
    storyAccess.mockResolvedValue(open);
    loadAnnualStory.mockResolvedValue({ ...story('a-1'), stats: { ...story('a-1').stats, runs: 3 } });
    expect((await GET(req())).status).toBe(404);
    storyAccess.mockResolvedValue({ ...open, preview: true });
    expect((await GET(req())).status).toBe(200);
  });

  it('answers 404 (not 500) when the story cannot be loaded', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: member });
    storyAccess.mockResolvedValue(open);
    loadAnnualStory.mockRejectedValue(new Error('db down'));
    expect((await GET(req())).status).toBe(404);
  });

  it.each([
    ['a youth athlete', { ids: new Set(['a-1']), failed: false }],
    ['anybody while who is youth cannot be read', { ids: new Set<string>(), failed: true }],
  ])('answers 404 to %s, before any run is read', async (_who, youth) => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: member });
    storyAccess.mockResolvedValue(open);
    youthAthleteIds.mockResolvedValueOnce(youth);
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ allowed: false, error: 'not found' });
    expect(loadAnnualStory).not.toHaveBeenCalled();
  });
});
