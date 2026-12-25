import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** GET /api/club/today: while nobody in the pack has a km this plan week there is no order, and somebody was "1 · me · 0 km". */

let me = 'b';
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: me } }) }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }) }));
vi.mock('@/lib/feed/private-run', () => ({ runsToLeaveOut: async () => new Set() }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { COACH_ID } = await import('@/lib/constants');
const { GET } = await import('@/app/api/club/today/route');

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-12-22T09:00:00Z')); // Tuesday; the plan week began on the 20th
afterAll(() => { vi.useRealTimers(); });

const run = (athlete_id: string, day: string, km: number) => db.tables.athlete_activities.push({
  id: `${athlete_id}-${day}`, athlete_id, distance: km * 1000, duration: km * 300, activity_type: 'running', start_time: `${day}T06:00:00+00:00` });
const pack = async (id = 'b') => { me = id; const r = await GET(new Request('https://x.test')); expect(r.status).toBe(200); return (await r.json()).pack; };

beforeEach(() => {
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'coach_id', 'status'], groups: ['id', 'name'],
    athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'activity_type', 'start_time'],
  } });
  db.tables.groups.push({ id: 'g2', name: 'Group 2' });
  for (const id of ['a', 'b', 'c', 'x']) db.tables.athletes.push({ id, name: id.toUpperCase(), avatar_url: null, group_id: id === 'x' ? 'g1' : 'g2', coach_id: COACH_ID, status: 'active' });
  run('a', '2026-12-15', 10); run('b', '2026-12-16', 20);
  run('x', '2026-12-21', 12); // another pack has begun
});

describe('the rank in the pack this week', () => {
  it('nobody has run yet: no rank for anyone, and last week stays', async () => {
    for (const id of ['a', 'b', 'c']) {
      const p = await pack(id);
      expect(p).toMatchObject({ rank: null, size: 3, gapToFirst: 0, totalKm: 0, lastWeekKm: 30 });
      expect(p.rows.map((r: { rank: unknown }) => r.rank)).toEqual([null, null, null]);
    }
  });
  it('what the app and the web ask before they draw the block: hidden', async () => {
    const p = await pack('a');
    expect(p.size > 1 && (p.rank ?? 0) > 0).toBe(false);
  });
  it('one run is enough for an order', async () => {
    run('c', '2026-12-21', 5);
    expect(await pack('c')).toMatchObject({ rank: 1, gapToFirst: 0 });
    const b = await pack('b');
    expect(b.rank).toBeGreaterThan(1);
    expect(b).toMatchObject({ gapToFirst: 5, lastRank: 1 });
    expect(b.rows[0]).toMatchObject({ id: 'c', rank: 1, km: 5 });
  });
});
