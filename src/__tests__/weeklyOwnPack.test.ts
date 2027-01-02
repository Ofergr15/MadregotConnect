// The trainee's own academy pack beside their own week (GET /api/dashboard/weekly `ownPack`), through the real route. Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown> }));
vi.mock('next/cache', () => ({ revalidateTag: () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
const weekly = await import('@/app/api/dashboard/weekly/route');

const ME = '11111111-1111-4111-8111-111111111111', WEEK = '2026-12-27';
const run = { dayOfWeek: 2, name: 'ריצה קלה', workoutKey: 'day-2-part-1-single', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000 }] };
const plan = (athlete_id: string | null) => { db.tables.weekly_plans = [{ id: 'p', coach_id: COACH_ID, week_start_date: WEEK, athlete_id, status: 'pushed', created_at: '2026-12-26T10:00:00Z', original_input: '', parsed_workouts: { workouts: [run] } }] as never; };
const me = (o: object = {}) => { db.tables.athletes = [{ id: ME, coach_id: COACH_ID, name: 'א', status: 'active', approved: true, is_academy: true, is_youth: false, group_id: null, academy_band_id: 'b10', ...o }] as never; };
const home = async () => { const r = await weekly.GET(new Request('http://x/api/dashboard/weekly')); expect(r.status).toBe(200); return r.json(); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T09:00:00+02:00') });
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  fails = () => false; h.caller = { athleteId: ME, isStaff: false, isSuperUser: false };
  db = createMemoryDb({ fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'approved', 'status', 'is_academy', 'is_youth', 'group_id', 'academy_band_id', 'birth_date', 'garmin_auth', 'is_test_account', 'role'],
    academy_bands: ['id', 'band_number', 'name', 'active'],
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'body', 'source', 'version', 'created_at'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    day_sessions: ['id', 'session_date', 'title', 'status', 'published_at', 'steps', 'deleted_at'],
  } });
  db.tables.academy_bands = [{ id: 'b10', band_number: 10, name: 'סאב 3:20', active: true }, { id: 'b5', band_number: 5, name: 'דבוקה 5', active: true }] as never;
  me(); plan(ME);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the pack over the trainee\'s own week', () => {
  it.each([['b10', { number: 10, name: 'סאב 3:20' }], ['b5', { number: 5, name: 'דבוקה 5' }]])('%s: its number and its name, and nothing more', async (academy_band_id, ownPack) => {
    me({ academy_band_id });
    const b = await home();
    expect([b.ownPlan, b.ownPack]).toEqual([true, ownPack]);
  });
  it('no pack, or no longer in the academy: left out', async () => {
    me({ academy_band_id: null }); expect(await home()).not.toHaveProperty('ownPack');
    me({ is_academy: false }); expect(await home()).not.toHaveProperty('ownPack');
  });
  it('the club\'s week never carries it', async () => {
    plan(null); me({ group_id: 'g1' });
    const b = await home();
    expect(b.ownPlan).toBe(false); expect(b).not.toHaveProperty('ownPack');
  });
  it('an admin viewing somebody: left out, as ownPlan', async () => {
    h.caller = { ...h.caller, viewingAsBy: 'admin' };
    expect(await home()).not.toHaveProperty('ownPack');
  });
  it('the pack was not read: the week still comes', async () => {
    fails = (q) => q.table === 'academy_bands';
    const b = await home();
    expect(b.hasPlan).toBe(true); expect(b).not.toHaveProperty('ownPack');
  });
});
