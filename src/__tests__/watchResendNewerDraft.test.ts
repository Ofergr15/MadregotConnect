// A club week is not sent again while its newest saved version is a draft: that send would publish the draft.
import { beforeEach, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { resendTo } from '@/lib/week-setup/watch-results';
import { createMemoryDb } from './helpers/memory-db';

const WEEK = '2026-12-20';
let db: ReturnType<typeof createMemoryDb>;
let unread = false;
const h = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, role: 'admin', name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string } }) => {
    h.sent.push(a.athlete.id);
    return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: 'success' };
  },
}));
const { POST } = await import('@/app/api/garmin/push-workouts/route');

const workout = { dayOfWeek: 4, name: 'x', steps: [] };
const plan = (id: string, status: string, created_at: string, over = {}) => db.tables.weekly_plans.push({
  id, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status, parsed_workouts: { workouts: [workout] }, created_at, ...over,
});
const send = async (planId: string, over: Record<string, unknown>) => {
  const res = await POST(new Request('http://x/api/garmin/push-workouts', {
    method: 'POST', body: JSON.stringify({ planId, weekStartDate: WEEK, batches: [{ workouts: [workout], athleteIds: ['a'] }], ...over }),
  }) as never);
  return { status: res.status, body: await res.json() };
};
const DAYS = { wholeWeek: false, resend: true };
const AGAIN = { wholeWeek: true, resend: true };
const statuses = () => db.tables.weekly_plans.map((p) => p.status);

beforeEach(() => {
  h.sent = []; unread = false;
  db = createMemoryDb({
    unique: { app_settings: [['key']] },
    schema: {
      athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'group_id'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
      app_settings: ['key', 'value', 'updated_at'],
    },
    fail: (q) => (unread && q.table === 'weekly_plans' && q.columns === 'id, status' ? { message: 'timeout' } : null),
  });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'g1', pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  db.tables.athletes.push({ id: 'a', name: 'a', coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, is_academy: false, group_id: 'g1' });
});

it.each([['days', DAYS, 'new'], ['days of the published row', DAYS, 'old'], ['the whole week', AGAIN, 'new'], ['the whole week of the published row', AGAIN, 'old']])(
  'a draft saved after the published week: %s is refused, and nothing is sent, recorded or changed', async (_case, over, id) => {
    plan('old', 'pushed', '2026-12-18T00:00:00Z'); plan('new', 'draft', '2026-12-19T00:00:00Z');
    expect(await send(id, over)).toMatchObject({ status: 409, body: { code: 'newer_draft' } });
    expect(h.sent).toEqual([]);
    expect(db.tables.app_settings).toEqual([]);
    expect(statuses()).toEqual(['pushed', 'draft']);
  });

it.each([['its days', DAYS], ['the whole week', AGAIN]])('the only row is a draft (saved again, or taken back): %s is not sent again', async (_case, over) => {
  plan('p', 'draft', '2026-12-19T00:00:00Z');
  db.tables.app_settings.push({ key: 'week_watch_results', updated_at: '2026-12-19T00:00:00Z', value: JSON.stringify({ [WEEK]: { at: '2026-12-19T00:00:00Z', by: 'x', runners: {
    a: { name: 'a', ok: false, error: 'x', at: '2026-12-19T00:00:00Z' }, b: { name: 'b', ok: true, at: '2026-12-19T00:00:00Z' },
  } } }) });
  const before = structuredClone(db.tables.app_settings);
  expect(await send('p', over)).toMatchObject({ status: 409, body: { code: 'newer_draft' } });
  expect(h.sent).toEqual([]);
  expect(db.tables.app_settings).toEqual(before);
  expect(statuses()).toEqual(['draft']);
});

it('the week setup still publishes a draft, with the ordinary send', async () => {
  plan('old', 'pushed', '2026-12-18T00:00:00Z'); plan('new', 'draft', '2026-12-19T00:00:00Z');
  expect((await send('new', { wholeWeek: true })).status).toBe(200);
  expect(statuses()).toEqual(['pushed', 'pushed']);
  expect(h.sent).toEqual(['a']);
});

it('the button: the missing ones of a week that is up; everybody while it is a draft, or when nobody is missing', () => {
  const failed = [{ id: 'a' }, { id: 'b' }];
  expect(resendTo('partial', failed)).toEqual(['a', 'b']);
  expect(resendTo('pushed', failed)).toEqual(['a', 'b']);
  expect(resendTo('draft', failed)).toBeNull();
  expect(resendTo('pushed', [])).toBeNull();
  expect(resendTo('pushed', undefined)).toBeNull();
});

it('an old draft, another week or a trainee\'s own draft refuses nothing', async () => {
  plan('older', 'draft', '2026-12-17T00:00:00Z'); plan('p', 'pushed', '2026-12-18T00:00:00Z');
  plan('next', 'draft', '2026-12-19T00:00:00Z', { week_start_date: '2026-12-27' });
  plan('own', 'draft', '2026-12-19T00:00:00Z', { athlete_id: 'a' });
  expect((await send('p', DAYS)).status).toBe(200);
  expect(h.sent).toEqual(['a']);
});

it('the rows could not be read: refused, nothing is sent', async () => {
  plan('p', 'pushed', '2026-12-18T00:00:00Z'); unread = true;
  expect((await send('p', DAYS)).status).toBe(503);
  expect(h.sent).toEqual([]);
});
