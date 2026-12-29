import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';

/** GET /api/academy/paces-in-force: what the web week builder prices a book workout by. Staff and own trainees only; not read is an error. */
let db: ReturnType<typeof createMemoryDb>;
let down = '';
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t) => t === down) }));
vi.mock('@/lib/auth-session', async (o) => ({
  ...(await o<object>()), requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Unauthorized', code: 'no_session' }),
}));
vi.mock('@/lib/academy/trainee-coaches', async (o) => ({
  ...(await o<object>()), coachIdsOf: async (_s: unknown, id: string) => { if (down === 'coaches') throw new Error('timeout'); return id === 'other' ? ['dan'] : ['me']; },
}));
const { GET } = await import('@/app/api/academy/paces-in-force/route');
const get = async (athleteIds: string, weekStart = '2026-10-11') => {
  const r = await GET(new Request(`http://x/api/academy/paces-in-force?athleteIds=${athleteIds}&weekStart=${weekStart}`));
  return { status: r.status, body: await r.json() };
};
const coach = (over = {}) => ({ athleteId: 'me', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false, ...over });
const TEST = '2026-09-16';

beforeEach(() => {
  down = ''; user = coach();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'coach_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'status'],
    academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
    academy_coach_decisions: ['id', 'athlete_id', 'coach_id', 'kind', 'action', 'basis_test_date', 'week_start', 'changes', 'reason', 'created_at'],
  } });
  for (const id of ['a1', 'a2', 'none', 'other', 'club']) {
    db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, is_academy: id !== 'club', academy_coach_id: 'me', status: 'active' });
    if (id !== 'none') db.tables.academy_tests.push({ id: `t-${id}`, athlete_id: id, test_date: TEST, protocol: '30min', duration_sec: 1800, distance_m: 6716, excluded_reason: null, status: 'approved' });
  }
  const decision = (n: number, over: object) => db.tables.academy_coach_decisions.push({ id: `d${n}`, athlete_id: 'a1', coach_id: null, kind: 'pace', action: 'apply', basis_test_date: TEST, reason: null, ...over });
  decision(1, { week_start: '2026-10-04', created_at: '2026-09-30T08:00:00Z', changes: { reps: -7 } });
  decision(2, { week_start: '2026-10-11', created_at: '2026-10-08T08:00:00Z', changes: { reps: -3 } });
});

describe('GET /api/academy/paces-in-force', () => {
  it('everybody who was asked for: the threshold, and what is in force in that week', async () => {
    expect(await get('a1,a2,none')).toEqual({ status: 200, body: { paces: {
      a1: { thresholdSec: 268, adjust: { reps: -10 } }, a2: { thresholdSec: 268, adjust: {} }, none: { thresholdSec: null, adjust: {} },
    } } });
    expect((await get('a1', '2026-10-04')).body.paces.a1.adjust).toEqual({ reps: -7 });
    expect((await get('a1', '2026-09-27')).body.paces.a1.adjust).toEqual({});
  });
  it.each(['other', 'club', 'nobody', 'a1,other'])('%s: not theirs to plan, so nothing of anybody', async (ids) => {
    const r = await get(ids);
    expect(r.status).toBe(403);
    expect(r.body).not.toHaveProperty('paces');
    expect(r.body.notYours).toEqual(ids.split(',').filter((id) => id !== 'a1'));
  });
  it('the manager may, for every trainee', async () => {
    user = coach({ role: 'admin', roles: ['admin'], isSuperUser: true });
    expect((await get('a1,other')).status).toBe(200);
  });
  it('a member, and nobody signed in: refused', async () => {
    user = coach({ isStaff: false, role: 'runner', roles: ['runner'] });
    expect((await get('a1')).status).toBe(403);
    user = null;
    expect((await get('a1')).status).toBe(401);
  });
  it('no week, or nobody: 400', async () => {
    expect((await get('a1', 'soon')).status).toBe(400);
    expect((await get('')).status).toBe(400);
  });
  it.each(['academy_tests', 'academy_coach_decisions', 'athletes'])('%s not read: an error, never "no update"', async (table) => {
    down = table;
    const r = await get('a2');
    expect(r.status).toBe(500);
    expect(r.body).not.toHaveProperty('paces');
  });
});
