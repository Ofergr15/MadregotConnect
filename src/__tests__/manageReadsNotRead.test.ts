import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/** Management screens: a read that failed is an error. Never "no polls", "nobody did it", or "this person does not exist". */
let db: ReturnType<typeof createMemoryDb>;
let broken = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const admin = async () => ({ denied: null, caller: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false } });
  return { ...(await orig<object>()), requireStaffCaller: admin, resolveVerifiedCaller: admin };
});
vi.mock('@/lib/access/require-content', () => ({ requireContentLevel: async () => ({ denied: null, user: { athleteId: 'me' }, levels: {} }) }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));

const { pollsOfWeek } = await import('@/lib/surveys');
const { loadBasis } = await import('@/lib/coach/week-suggestion-server');
const WEEK = '2026-12-13';
const timeout = expect.objectContaining({ code: '57014' });

beforeEach(() => {
  broken = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    maxRows: 1000,
    schema: {
      surveys: ['id', 'question_he', 'closes_at', 'created_at', 'created_by', 'audience_type', 'audience_id'],
      survey_responses: ['id', 'survey_id', 'athlete_id'],
      athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'is_super_user', 'strava_athlete_id', 'status', 'group_id', 'is_academy', 'avatar_url'],
      groups: ['id', 'name'],
      app_settings: ['key', 'value'],
      challenges: ['id', 'name_he', 'metric', 'target_value', 'start_date', 'end_date', 'active', 'badge_id'],
      badges: ['id', 'active'],
      athlete_badges: ['id', 'badge_id', 'awarded_at'],
      events: ['id', 'name', 'date', 'kind'],
      scheduled_notifications: ['id', 'title_he', 'last_sent_at', 'sent_count', 'kind', 'status'],
      store_orders: ['id', 'athlete_id', 'status', 'total', 'contact_phone', 'notes', 'created_at'],
      store_order_items: ['id', 'order_id', 'product_name_he', 'size', 'quantity', 'unit_price'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
      activity_plan_matches: ['weekly_plan_id', 'workout_key', 'athlete_id', 'group_number'],
    },
    fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push({ id: 'a', coach_id: COACH_ID, name: 'Runner A', role: 'runner', status: 'active', group_id: 'g1', is_academy: false });
});

describe('the polls of a week', () => {
  const read = () => pollsOfWeek(db.client as never, WEEK, '2026-12-19', new Date('2026-12-15T10:00:00Z'));
  beforeEach(() => {
    db.tables.surveys.push({ id: 's', question_he: 'q', closes_at: null, created_at: '2026-12-14T10:00:00Z', created_by: 'me', audience_type: 'all', audience_id: null });
  });
  it.each(['surveys', 'survey_responses', 'athletes'])('%s not read is an error', async (table) => {
    broken = table;
    await expect(read()).rejects.toEqual(timeout);
  });
  it('counts the answers past the first thousand', async () => {
    for (let i = 0; i < 1005; i++) db.tables.survey_responses.push({ id: `r${String(i).padStart(5, '0')}`, survey_id: 's', athlete_id: `p${i}` });
    expect(await read()).toMatchObject([{ id: 's', answered: 1005 }]);
  });
});

describe('next week’s suggestion', () => {
  beforeEach(() => {
    db.tables.groups.push({ id: 'g1', name: 'SUB 2:30' });
    db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-12T00:00:00Z', parsed_workouts: { workouts: [{ dayOfWeek: 1, name: 'קל', steps: [] }] } });
  });
  it.each(['groups', 'athletes', 'activity_plan_matches'])('is not built when %s was not read', async (table) => {
    broken = table;
    await expect(loadBasis(db.client as never, 1, '2026-12-20')).rejects.toThrow('timeout');
  });
});

it('deleting a member who was not read says that, not "not found"', async () => {
  broken = 'athletes';
  const { POST } = await import('@/app/api/admin/people/delete/route');
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'a', mode: 'soft' }) }));
  expect(res.status).toBe(500);
  expect(db.tables.athletes).toHaveLength(1);
});

it('store orders whose lines were not read are an error, not empty orders', async () => {
  db.tables.store_orders.push({ id: 'o', athlete_id: 'a', status: 'new', total: 10, contact_phone: null, notes: null, created_at: '2026-12-14T10:00:00Z' });
  const { GET } = await import('@/app/api/admin/store/orders/route');
  const read = () => GET(new Request('http://x/api/admin/store/orders'));
  expect((await read()).status).toBe(200);
  broken = 'store_order_items';
  expect((await read()).status).toBe(500);
});

describe('content and permissions', () => {
  const content = async () => (await import('@/app/api/admin/content/route')).GET(new Request('http://x/api/admin/content'));
  const access = async () => (await (await import('@/app/api/admin/access/route')).GET(new Request('http://x/api/admin/access')))!;
  it.each(['challenges', 'badges', 'athlete_badges', 'events', 'scheduled_notifications'])('content: %s not read is an error', async (table) => {
    expect((await content()).status).toBe(200);
    broken = table;
    expect((await content()).status).toBe(500);
  });
  it('permissions: who may do what is never "nobody" because it was not read', async () => {
    broken = 'athletes';
    expect((await access()).status).toBe(500);
    broken = 'app_settings';
    expect((await access()).status).toBe(500);
    broken = '';
    expect(await (await access()).json()).toEqual({ grants: {}, log: [], supers: [] });
  });
});
