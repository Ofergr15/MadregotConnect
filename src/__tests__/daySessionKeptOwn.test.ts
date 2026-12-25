// The day session's send says who keeps a day of their own instead of counting them as sent, over the real
// send and the real Garmin door, on an in-memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ created: 0, after: [] as Array<Promise<unknown>>, seq: 0, plansDown: false, note: null as string | null, pushes: [] as Array<{ athleteId: string; kind: string }> }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: Promise<unknown>) => { h.after.push(p); } }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }),
}));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout() { return `w${++h.created}`; }
    async scheduleWorkout() {}
    async deleteWorkout() {}
    async verifyWorkoutOnAccount() {}
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; kind: string }) => { h.pushes.push({ athleteId: p.athleteId, kind: p.kind }); } }));

const DATE = '2026-12-23', WEEK = '2026-12-20';
// A date that has passed is not sent (lib/day-session/watch.ts): these stand on the day itself.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T08:00:00Z') });
vi.mock('@/lib/day-session/server', async (orig) => ({
  ...(await orig<object>()),
  readDaySession: async () => ({ setup: true, session: { id: 's', date: DATE, title: 'טמפו', description: h.note, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] } }),
}));

const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'group_id', 'status', 'approved', 'is_academy', 'coach_id', 'max_hr_bpm'],
    groups: ['id', 'pace_profile', 'coach_id'],
    athlete_devices: ['id', 'athlete_id', 'revoked_at', 'scheduler_authorized'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'garmin_workout_id', 'workout_key', 'status', 'error_message', 'provider', 'device_confirmed_at', 'superseded_at', 'created_at', 'provider_plan_id'],
  },
  defaults: { workout_deliveries: () => ({ provider: 'garmin', created_at: new Date(Date.now() + ++h.seq).toISOString() }) },
});
const down = () => {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '08006', message: 'connection failure' } }).then(ok) };
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'order', 'limit', 'range', 'maybeSingle']) q[m] = () => q;
  return q;
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: string) => (t === 'weekly_plans' && h.plansDown ? down() : mem.client.from(t)), rpc: async () => ({ data: true, error: null }) }),
}));

const { dayWatchChanges } = await import('@/lib/watch/changes');
const { POST } = await import('@/app/api/day-session/watch/route');
const send = async (athleteIds: string[]) => {
  const res = await POST(new Request('https://x.test/api/day-session/watch', { method: 'POST', body: JSON.stringify({ date: DATE, athleteIds }) }));
  const body = await res.json();
  while (h.after.length) await h.after.shift();
  return body;
};
/** Who really has the session on Garmin. The row's status can't say it: push-week answers "success" for a kept day too. */
const reached = () => mem.tables.workout_deliveries.filter((r) => r.workout_key === `day:${DATE}` && r.garmin_workout_id).map((r) => r.athlete_id).sort();
const ownWeek = (who: string, steps: unknown[]) => mem.tables.weekly_plans.push({
  id: `plan-${who}`, coach_id: COACH_ID, athlete_id: who, week_start_date: WEEK, status: 'pushed', created_at: '2026-01-01T00:00:00Z',
  parsed_workouts: { workouts: [{ dayOfWeek: 3, name: 'שלו', steps }] },
});

describe('more runners than one send takes', () => {
  it('nobody is sent to, and the answer says so; 300 go through', async () => {
    const many = (n: number) => ['plain', ...Array.from({ length: n - 1 }, (_, i) => `x${i}`)];
    const res = await POST(new Request('https://x.test/api/day-session/watch', { method: 'POST', body: JSON.stringify({ date: DATE, athleteIds: many(301) }) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: 'too-many', most: 300, code: 'bad_request', error: expect.stringContaining('301') });
    expect(h.after).toHaveLength(0);
    expect(reached()).toEqual([]);
    expect(await send(many(300))).toMatchObject({ queued: 1, skipped: 299 });
    expect(reached()).toEqual(['plain']);
  });
});

beforeEach(() => {
  for (const t of Object.keys(mem.tables)) mem.tables[t] = [];
  Object.assign(h, { created: 0, after: [], plansDown: false, pushes: [] });
  for (const [id, name, academy] of [['plain', 'א', false], ['own', 'ב', true], ['rest', 'ג', true], ['elsewhere', 'ד', true]] as const) {
    mem.tables.athletes.push({ id, name, email: null, role: 'runner', extra_roles: null, is_super_user: false, garmin_auth: { t: 1 }, group_id: null, status: 'active', approved: true, is_academy: academy, coach_id: COACH_ID, max_hr_bpm: null });
  }
  ownWeek('own', [{ order: 1, type: 'active' }]);
  mem.tables.workout_deliveries.push({ id: 'd-own', plan_id: 'plan-own', athlete_id: 'own', workout_date: DATE, workout_key: 'k', status: 'success', garmin_workout_id: 'g', provider: 'garmin', created_at: '2026-01-01T00:00:00Z' });
  ownWeek('rest', []);
  // Their own week, and nothing of it on this date's watch.
  ownWeek('elsewhere', [{ order: 1, type: 'active' }]);
});

describe('who keeps a day of their own', () => {
  it('is named apart, and is exactly who the send did not reach; the old fields stay', async () => {
    const body = await send(['plain', 'own', 'rest', 'elsewhere', 'nobody']);
    expect(body).toEqual({ queued: 4, skipped: 1, keptOwn: [{ athleteId: 'own', name: 'ב' }, { athleteId: 'rest', name: 'ג' }] });
    expect(reached()).toEqual(['elsewhere', 'plain']);
    expect(h.created).toBe(2);
  });

  it('nobody: the answer is as it was', async () => {
    expect(await send(['plain', 'elsewhere'])).toEqual({ queued: 2, skipped: 0 });
  });

  it('unreadable: said as null, and it is not sent: the day may be their own', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.plansDown = true;
    expect(await send(['plain'])).toEqual({ queued: 1, skipped: 0, keptOwn: null });
    expect(reached()).toEqual([]);
    expect(h.created).toBe(0);
    // A failure the coach sees and can send again.
    expect(mem.tables.workout_deliveries.filter((r) => r.athlete_id === 'plain')).toMatchObject([{ status: 'failed' }]);
  });

  it('nobody gets a message they did not get before', async () => {
    await send(['plain', 'own']);
    expect(h.pushes.filter((p) => p.kind !== 'watch_sync')).toEqual([{ athleteId: 'coach', kind: 'day_session_watch' }]);
  });
});

describe("the coach's note on a one-day session", () => {
  it('goes to the watch with it, and a copy sent before notes went is not taken for an old version', async () => {
    h.note = 'נפגשים ליד המים';
    try {
      await send(['plain']);
      const row = mem.tables.workout_deliveries.find((r) => r.athlete_id === 'plain' && r.garmin_workout_id)!;
      expect(row.workout_data).toMatchObject({ workoutName: 'טמפו', description: 'נפגשים ליד המים' });
      expect((await dayWatchChanges(DATE)).staleAthletes).toEqual([]);
      const { watchText: _now, ...sent } = row.workout_data as Record<string, unknown>;
      row.workout_data = { ...sent, description: 'Added by Madregot app' };
      expect((await dayWatchChanges(DATE)).staleAthletes).toEqual([]);
      row.workout_data = { ...(row.workout_data as object), workoutName: 'אחר' };
      expect((await dayWatchChanges(DATE)).staleAthletes).toEqual(['plain']);
    } finally { h.note = null; }
  });
});
