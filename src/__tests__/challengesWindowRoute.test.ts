// GET /api/challenges — default = running today only; ?window=all (native challenges hub) adds
// upcoming and recently ended rows. Gate unchanged (self-or-staff).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const ME = '11111111-1111-4111-8111-111111111111';
const TODAY = '2026-12-10';

const SCHEMA = {
    challenges: ['id', 'badge_id', 'name_he', 'name_en', 'description_he', 'description_en', 'metric', 'target_value', 'scope', 'start_date', 'end_date', 'active'],
    badges: ['id', 'icon', 'icon_url'],
    athlete_badges: ['athlete_id', 'badge_id', 'awarded_at'],
  };
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => TODAY }));
const progressCalls: string[] = [];
/** Challenges whose progress could not be read. */
const unread = new Set<string>();
vi.mock('@/lib/challenges/engine', () => ({
  computeChallengeProgress: async (_db: unknown, _a: string, c: { id: string }) => { progressCalls.push(c.id); if (unread.has(c.id)) throw new Error('not read'); return 7; },
}));
let caller: { athleteId: string; isStaff: boolean; isSuperUser: boolean } | null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : { denied: new Response('{}', { status: 401 }), caller: null }),
}));

const get = async (q: string) => {
  const { GET } = await import('@/app/api/challenges/route');
  const res = await GET(new Request(`http://x/api/challenges?${q}`));
  return { status: res.status, body: await res.json() };
};
const row = (id: string, start: string, end: string, active = true) => ({
  id, badge_id: `b-${id}`, name_he: id, name_en: id, description_he: null, description_en: null,
  metric: 'km', target_value: 100, scope: 'individual', start_date: start, end_date: end, active,
});

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  progressCalls.length = 0;
  unread.clear();
  caller = { athleteId: ME, isStaff: false, isSuperUser: false };
  db.tables.challenges.push(
    row('now', '2026-12-01', '2026-12-31'),
    row('soon', '2027-01-01', '2027-01-31'),
    row('ended', '2026-11-01', '2026-11-30'),
    row('old', '2026-01-01', '2026-01-31'),
    row('off', '2026-12-01', '2026-12-31', false),
  );
});

describe('GET /api/challenges', () => {
  it('default: only challenges running today (the PWA grid relies on it)', async () => {
    const r = await get(`athleteId=${ME}`);
    expect(r.status).toBe(200);
    expect(r.body.challenges.map((c: { id: string }) => c.id)).toEqual(['now']);
  });

  it('window=all: running, upcoming and ended within 90 days; never inactive or older', async () => {
    const r = await get(`athleteId=${ME}&window=all`);
    const ids = r.body.challenges.map((c: { id: string }) => c.id).sort();
    expect(ids).toEqual(['ended', 'now', 'soon']);
  });

  it('window=all: an upcoming challenge reports 0 without computing progress', async () => {
    const r = await get(`athleteId=${ME}&window=all`);
    const soon = r.body.challenges.find((c: { id: string }) => c.id === 'soon');
    expect(soon).toMatchObject({ current: 0, startDate: '2027-01-01', completed: false });
    expect(progressCalls).not.toContain('soon');
  });

  it('window=all: an ended one that could not be counted is left out and said; the others stay', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await get(`athleteId=${ME}&window=all`)).body).not.toHaveProperty('missing');
    unread.add('ended');
    const r = await get(`athleteId=${ME}&window=all`);
    expect(r.status).toBe(200);
    expect(r.body.challenges.map((c: { id: string }) => c.id).sort()).toEqual(['now', 'soon']);
    expect(r.body.missing).toEqual(['ended']);
  });

  it('a running one that could not be counted is still an error, not 0', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    unread.add('now');
    expect((await get(`athleteId=${ME}`)).status).toBe(500);
  });

  it('the gate is unchanged: another member is refused, window or not', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    expect((await get(`athleteId=${other}&window=all`)).status).toBe(403);
    caller = null;
    expect((await get(`athleteId=${ME}&window=all`)).status).toBe(401);
  });
});
