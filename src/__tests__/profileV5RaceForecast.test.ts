import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { raceForecastFor } from '@/lib/profile/race-forecast';
import { estimateFinish } from '@/lib/academy/goal';
import { COACH_ID } from '@/lib/constants';

/**
 * Profile v5 (45.5), סקירה race card. HANDOFF §5/§10.2 and the owner's 11:30 default: no
 * forecast outside the academy (the card hides זמן צפוי and פער). Academy trainees get the
 * academy's own estimate, under the academy's own coach scope.
 */

// The real self-or-staff gate runs; only the session and the DB are faked.
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const member = (athleteId: string) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', isCoreRunner: false });
const SELF = member('a1');
const OTHER = member('a2');
const STAFF = { ...member('c1'), role: 'coach', isStaff: true };
const ADMIN = { ...member('m1'), role: 'admin', roles: ['admin'], isStaff: true };

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const loadGoal = vi.fn();
const loadThresholdPace = vi.fn();
vi.mock('@/lib/academy/goal-server', () => ({
  loadGoal: (...a: unknown[]) => loadGoal(...a),
  loadThresholdPace: (...a: unknown[]) => loadThresholdPace(...a),
}));
// Paired coaches per trainee; self and the manager/admin pass as in the real mayCoach.
const pairs: Record<string, string[]> = { a1: ['c9'] };
vi.mock('@/lib/academy/pairing-server', () => ({
  mayCoach: async (c: { athleteId: string | null; role?: string; isSuperUser?: boolean }, id: string) =>
    c.athleteId === id || !!c.isSuperUser || c.role === 'admin' || (pairs[id] ?? []).includes(c.athleteId ?? ''),
}));

const { GET } = await import('@/app/api/athletes/[id]/race-forecast/route');
const call = (id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/race-forecast`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const seed = (isAcademy: boolean) => db.tables.athletes.push({ id: 'a1', coach_id: COACH_ID, is_academy: isAcademy });

beforeEach(() => {
  user = null;
  loadGoal.mockReset().mockResolvedValue({ goal: { goalType: 'half', distanceKm: 21.0975, goalTimeSec: 5520 }, source: 'goals', stored: true });
  loadThresholdPace.mockReset().mockResolvedValue(250);
  db = createMemoryDb({ schema: { athletes: ['id', 'coach_id', 'is_academy'] } });
});

describe('raceForecastFor', () => {
  it('non-academy: never available, even with a distance, goal and threshold', () => {
    const r = raceForecastFor({ athleteId: 'a1', isAcademy: false, distanceKm: 21.1, goalSec: 5520, thresholdSecPerKm: 250 });
    expect(r).toEqual({ athleteId: 'a1', isAcademy: false, available: false, reason: 'not_academy', distanceKm: null, forecast: null, goalSec: null, gapSec: null });
  });
  it('academy: the academy estimate, gap = realistic − goal (positive = slower)', () => {
    const est = estimateFinish(250, 21.0975)!;
    const r = raceForecastFor({ athleteId: 'a1', isAcademy: true, distanceKm: 21.0975, goalSec: 5520, thresholdSecPerKm: 250 });
    expect(r.available).toBe(true);
    expect(r.forecast).toEqual({ realisticSec: est.realistic, ambitiousSec: est.ambitious, conservativeSec: est.conservative, source: 'academy_threshold_test' });
    expect(r.gapSec).toBe(est.realistic - 5520);
  });
  it('academy without a goal time: forecast, no gap', () => {
    const r = raceForecastFor({ athleteId: 'a1', isAcademy: true, distanceKm: 10, goalSec: null, thresholdSecPerKm: 250 });
    expect(r.available).toBe(true);
    expect(r.goalSec).toBeNull();
    expect(r.gapSec).toBeNull();
  });
  it('academy edge cases: no distance, no test, out of Riegel range', () => {
    expect(raceForecastFor({ athleteId: 'a1', isAcademy: true, distanceKm: null, thresholdSecPerKm: 250 }).reason).toBe('no_race_distance');
    expect(raceForecastFor({ athleteId: 'a1', isAcademy: true, distanceKm: 21.1, thresholdSecPerKm: null }).reason).toBe('no_threshold_test');
    expect(raceForecastFor({ athleteId: 'a1', isAcademy: true, distanceKm: 100, thresholdSecPerKm: 250 }).reason).toBe('out_of_range');
  });
});

describe('GET /api/athletes/[id]/race-forecast', () => {
  it('self, non-academy: 200 not_academy, and no goal or test is read', async () => {
    user = SELF; seed(false);
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ available: false, reason: 'not_academy', forecast: null, gapSec: null });
    expect(loadGoal).not.toHaveBeenCalled();
    expect(loadThresholdPace).not.toHaveBeenCalled();
  });
  it('self, academy: 200 with the forecast', async () => {
    user = SELF; seed(true);
    const body = await (await call()).json();
    expect(body).toMatchObject({ isAcademy: true, available: true, distanceKm: 21.0975, goalSec: 5520 });
    expect(body.forecast.realisticSec).toBe(estimateFinish(250, 21.0975)!.realistic);
  });
  it('staff on a non-academy member: 200', async () => {
    user = STAFF; seed(false);
    expect((await call()).status).toBe(200);
  });
  it('admin on an academy trainee: 200', async () => {
    user = ADMIN; seed(true);
    expect((await call()).status).toBe(200);
  });
  it('a coach who is not this trainee\'s coach: 403, nothing read', async () => {
    user = STAFF; seed(true);
    expect((await call()).status).toBe(403);
    expect(loadThresholdPace).not.toHaveBeenCalled();
  });
  it('another member: 403, the athlete row is not even read', async () => {
    user = OTHER; seed(true);
    expect((await call()).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('signed out: 401', async () => {
    seed(false);
    expect((await call()).status).toBe(401);
  });
  it('unknown athlete: 404', async () => {
    user = STAFF;
    expect((await call()).status).toBe(404);
  });
});
