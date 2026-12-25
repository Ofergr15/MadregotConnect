import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/** GET /api/packs/:id/home: the app says "אין אימון היום" for `today: null`, so a plan that was not read must not be null. */

vi.mock('@/lib/auth/self-or-staff', () => ({ requirePackLeader: async () => ({ denied: null, caller: { athleteId: 'l', isStaff: true, isSuperUser: false }, asLeader: false }) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-22' }));
let db: ReturnType<typeof createMemoryDb>;
let broken = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { GET } = await import('@/app/api/packs/[id]/home/route');
const home = async () => { const r = await GET(new Request('https://x.test'), { params: Promise.resolve({ id: 'g2' }) }); return { status: r.status, body: await r.json() }; };

beforeEach(() => {
  broken = '';
  db = createMemoryDb({
    schema: {
      groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'], athletes: ['id', 'name', 'avatar_url', 'last_seen_at', 'status', 'group_id'],
      day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
      weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'start_time'],
      pack_moments: ['id', 'pack_id', 'kind', 'body', 'send_at', 'sent_at', 'ready_by'],
    },
    // Of `groups`, only the goals fail: without the pack's own row there is no page to show.
    fail: (q) => (q.table === broken && (broken !== 'groups' || String(q.columns).includes('pace_profile')) ? { message: 'canceling statement due to statement timeout' } : null),
  });
  ['2:30', '2:35', '2:45'].forEach((goal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `SUB ${goal}`, coach_id: COACH_ID, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${i + 1}` }));
  db.tables.athletes.push({ id: 'm1', name: 'Dana', status: 'active', group_id: 'g2' });
  db.tables.athlete_activities.push({ id: 'r', athlete_id: 'm1', start_time: '2026-12-19T06:00:00+00:00' });
  db.tables.weekly_plans.push({ id: 'p', athlete_id: null, week_start_date: '2026-12-20', status: 'pushed', created_at: '2026-12-19T10:00:00Z',
    parsed_workouts: { group1: { workouts: [] }, group2: { workouts: [{ dayOfWeek: 2, workoutName: 'Pack 2 tempo', steps: [] }] } } });
});

describe("the leader's home, today's session", () => {
  it('read: the session, or null when there is none', async () => {
    expect((await home()).body).toMatchObject({ todayRead: true, today: { title: 'Pack 2 tempo' } });
    db.tables.weekly_plans = [];
    expect((await home()).body).toMatchObject({ todayRead: true, today: null });
  });
  it.each(['weekly_plans', 'day_sessions', 'groups', 'pack not known'])('%s, not read: says so, and the rest of the page stays', async (t) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    if (t === 'pack not known') for (const g of db.tables.groups) Object.assign(g, { name: 'הארנבות', pace_profile: null });
    else broken = t;
    const { status, body } = await home();
    expect(status).toBe(200);
    expect(body).toMatchObject({ todayRead: false, today: { date: '2026-12-22', title: 'האימון לא נטען', time: null, place: null, paceText: null } });
    expect(body.members).toEqual([expect.objectContaining({ athleteId: 'm1', daysSinceRun: 3, noRunOnRecord: false })]);
    quiet.mockRestore();
  });
});

// "0 of N read" was the same answer for a plan nobody has read, a week that is not out, and a failed read.
describe("the leader's home, is a plan out", () => {
  it('out, with who read it', async () => {
    db.tables.athletes[0].last_seen_at = '2026-12-20T08:00:00Z';
    db.tables.athletes.push({ id: 'm2', name: 'Noa', status: 'active', group_id: 'g2', last_seen_at: '2026-12-18T08:00:00Z' });
    expect((await home()).body).toMatchObject({ planState: 'out', readCount: 1, memberCount: 2 });
  });
  it('not out: nothing there, or only a draft', async () => {
    db.tables.weekly_plans[0].status = 'draft';
    expect((await home()).body).toMatchObject({ planState: 'not_out', readCount: 0, memberCount: 1 });
    db.tables.weekly_plans = [];
    expect((await home()).body).toMatchObject({ planState: 'not_out', readCount: 0 });
  });
  it('not read is neither', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    broken = 'weekly_plans';
    expect((await home()).body).toMatchObject({ planState: 'not_read', readCount: 0, memberCount: 1 });
    quiet.mockRestore();
  });
});
