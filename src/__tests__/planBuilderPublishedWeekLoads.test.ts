import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The published week of 27.12 answered 503 "migration pending" for days: the push summary embedded athletes on
 * plan_push_status, which has no foreign key (migration 187), and PostgREST refuses that. The memory database resolves
 * any embed, so no test saw it. Here plan_push_status refuses an embed the way the real one does.
 */
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, role: 'coach', roles: ['coach'] } }) }));

const week = await import('@/app/api/plan-builder/weeks/[week]/route');
const push = await import('@/app/api/plan-builder/weeks/[week]/push/route');

const W = '2026-12-27';
const params = { params: Promise.resolve({ week: W }) };
const req = (path = '') => new Request(`http://x/api/plan-builder/weeks/${W}${path}`) as never;
const NO_RELATION = { code: 'PGRST200', message: "Could not find a relationship between 'plan_push_status' and 'athletes' in the schema cache" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00Z') });
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    },
    fail: (q) => (q.table === 'plan_push_status' && q.columns?.includes('(') ? NO_RELATION : null),
  });
  const body = { workouts: [{ dayOfWeek: 1, name: 'Tempo', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'open' }] }] };
  db.tables.athletes.push(
    { id: 'a', name: 'Avi', status: 'active', garmin_auth: {}, is_academy: false, group_id: null },
    { id: 'b', name: 'Dana', status: 'active', garmin_auth: {}, is_academy: true, group_id: null },
  );
  db.tables.weekly_plan_versions.push({ id: 'v1', week_start: W, athlete_id: null, plan_id: null, version: 1, body, state: 'published', published_at: '2026-12-26T18:00:00Z', published_by: 'coach', created_by: 'coach', created_at: '2026-12-26T17:00:00Z' });
  const sent = { version_id: 'v1', error: null, attempts: 1, retry_at: null, updated_at: '2026-12-26T18:01:00Z' };
  db.tables.plan_push_status.push(
    { ...sent, athlete_id: 'a', state: 'sent', error_code: null },
    { ...sent, athlete_id: 'b', state: 'failed', error_code: 'unknown' },
  );
});
afterEach(() => { vi.useRealTimers(); });

describe('a published week that was sent to watches', () => {
  it('opens in the plan builder, with who got it by name', async () => {
    const res = await week.GET(req(), params);
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.published).toMatchObject({ id: 'v1', state: 'published' });
    expect(json.push).toMatchObject({ sent: 1, failed: 1 });
    expect(json.push.athletes).toEqual(expect.arrayContaining([
      expect.objectContaining({ athleteId: 'a', name: 'Avi', academy: false, state: 'sent' }),
      expect.objectContaining({ athleteId: 'b', name: 'Dana', academy: true, state: 'failed' }),
    ]));
  });

  it('its send status loads on its own too', async () => {
    const res = await push.GET(req('/push'), params);
    expect(res.status).toBe(200);
    expect((await res.json()).athletes).toHaveLength(2);
  });
});
