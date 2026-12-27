import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { SUPER_USER_EMAIL } from '@/lib/constants';

/**
 * The coach's "⚠️ משוב אימון" alert names its reason. It was chosen from the CURRENT answers,
 * so a runner whose pain was already reported and who now marked 9/10 difficulty, or asked for
 * feedback, was announced as "דיווח על כאב" again — the alert's reason must be the trigger
 * that fired it (pain / hard / ask).
 */
const TRAINEE = uid();
const RINA = uid();
const OTHER = uid();
const HEAD = uid();

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: TRAINEE } }),
  requireStaffCaller: async () => ({ denied: null }),
}));
const notifyStaff = vi.fn(async (_o: unknown) => {});
const MANAGER = uid();
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: unknown) => notifyStaff(o) }));
const notifyAthlete = vi.fn(async (_o: any) => {});
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: unknown) => notifyAthlete(o) }));
let coachesOf: string[] = [RINA];
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => coachesOf }));

const { POST } = await import('@/app/api/workout-feedback/route');
const post = (body: Record<string, unknown>) => POST(new Request('http://x/api/workout-feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: TRAINEE, activityId: 777, ...body }),
}));

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment'],
      athletes: ['id', 'name', 'avatar_url', 'is_academy', 'role', 'extra_roles', 'email', 'status', 'is_super_user'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id'],
    },
    defaults: { workout_feedback: () => ({ id: uid() }) },
  });
  db.tables.athletes.push({ id: TRAINEE, name: 'Dana', avatar_url: null, email: 'dana@x.com', is_academy: true, role: 'runner' });
  db.tables.athletes.push({ id: HEAD, name: 'Ofer', avatar_url: null, email: SUPER_USER_EMAIL });
  db.tables.athletes.push({ id: MANAGER, name: 'Eldar', role: 'academy_coach', extra_roles: ['academy_manager'] });
  db.tables.athlete_activities.push({ id: uid(), athlete_id: TRAINEE, garmin_activity_id: 777 });
  db.tables.athlete_activities.push({ id: uid(), athlete_id: OTHER, garmin_activity_id: 888 });
  notifyStaff.mockClear();
  notifyAthlete.mockClear();
  coachesOf = [RINA];
});

const reasons = () => notifyStaff.mock.calls.map((c) => {
  const o = c[0] as { copy: (l: string) => { body: string } };
  return o.copy('he').body;
});

describe('the alert reason is the trigger that fired it', () => {
  it('pain already reported, now hard (9) → "קושי גבוה מאוד", not pain', async () => {
    await post({ feel: 2, difficulty: 5, pain: true });
    notifyStaff.mockClear();
    await post({ feel: 2, difficulty: 9, pain: true });
    expect(reasons()).toEqual(['Dana: קושי גבוה מאוד']);
  });

  it('pain already reported, now asks for feedback → "בקשת משוב"', async () => {
    await post({ feel: 2, difficulty: 5, pain: true });
    notifyStaff.mockClear();
    await post({ feel: 2, difficulty: 5, pain: true, wantsFeedback: true });
    expect(reasons()).toEqual(['Dana: בקשת משוב']);
  });

  it('hard already reported, now asks for feedback → "בקשת משוב"', async () => {
    await post({ feel: 2, difficulty: 9 });
    notifyStaff.mockClear();
    await post({ feel: 2, difficulty: 9, wantsFeedback: true });
    expect(reasons()).toEqual(['Dana: בקשת משוב']);
  });

  it('a new pain report still says pain (it wins over hard/ask in the same save)', async () => {
    await post({ feel: 2, difficulty: 9, pain: true, wantsFeedback: true });
    // The second alert is for the staff who may not see the pain: `narrow` takes everybody else off it.
    expect(reasons()).toEqual(['Dana: דיווח על כאב', 'Dana: קושי גבוה מאוד']);
    expect(notifyStaff.mock.calls.every((c) => typeof (c[0] as { narrow?: unknown }).narrow === 'function')).toBe(true);
  });

  it('the coach push carries the same reason', async () => {
    await post({ feel: 2, difficulty: 5, pain: true });
    notifyAthlete.mockClear();
    await post({ feel: 2, difficulty: 9, pain: true });
    const bodies = notifyAthlete.mock.calls.map((c) => (c[0] as { copy: (l: string) => { body: string } }).copy('he').body);
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) expect(b).toBe('Dana: קושי גבוה מאוד');
  });
});
