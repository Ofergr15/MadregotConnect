// A send to the watches never takes a published week away from its runners: when nobody got it,
// weekly_plans.status stays; and a week taken back while the send ran stays taken back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { createMemoryDb } from './helpers/memory-db';

const WEEK = '2026-12-20';
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ fail: [] as string[], during: null as null | (() => void | Promise<unknown>), dropped: [] as string[], dropFails: false }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => { h.dropped.push('weekly-plans'); if (h.dropFails) throw new Error('no store'); } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string } }) => {
    await h.during?.();
    const failed = h.fail.includes(a.athlete.id);
    return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: failed ? 'failed' : 'success', ...(failed ? { error: '401 Unauthorized' } : {}) };
  },
}));

const { POST } = await import('@/app/api/garmin/push-workouts/route');
const { PUT } = await import('@/app/api/plans/route');
const { unpublish } = await import('@/lib/plan-builder/server');

const workout = { dayOfWeek: 4, name: 'x', steps: [] };
const send = async (athleteIds: string[], over: Record<string, unknown> = {}) => (await POST(new Request('http://x/api/garmin/push-workouts', {
  method: 'POST', body: JSON.stringify({ planId: 'p', weekStartDate: WEEK, wholeWeek: false, batches: [{ workouts: [workout], athleteIds }], ...over }),
}) as never)).json();
const status = () => db.tables.weekly_plans[0].status;

function week(st: string) {
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'group_id'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'updated_at', 'source', 'version', 'body'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'g1', pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  for (const id of ['a', 'b', 'c']) {
    db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, is_academy: false, group_id: 'g1' });
  }
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: st, parsed_workouts: { workouts: [workout] }, created_at: '2026-12-19T00:00:00Z' });
  db.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'p', state: 'published', week_start: WEEK, athlete_id: null, version: 1, body: { workouts: [workout] }, created_at: '2026-12-19T00:00:00Z' });
}

// Before the day of the workout: a club week is sent from today on.
beforeEach(() => { h.fail = []; h.during = null; h.dropped = []; h.dropFails = false; vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('a send that reached nobody', () => {
  // The plan builder publishes without writing week_watch_results, so the first resend of its week
  // finds no record of who has it.
  it.each([
    ['pushed', 'the first resend, no record kept', { resend: true }], ['partial', 'the first resend, no record kept', { resend: true }],
    ['pushed', 'some days', {}], ['pushed', 'the whole week', { wholeWeek: true }],
  ])('leaves a %s week as it was, and its runners keep it: %s', async (st, _case, over) => {
    week(st); h.fail = ['a'];
    expect(db.tables.app_settings).toEqual([]);
    const body = await send(['a'], over);
    expect(body.results).toMatchObject([{ athleteId: 'a', status: 'failed' }]);
    expect(status()).toBe(st);
    expect(withoutDraftsFor(db.tables.weekly_plans as never[], false)).toHaveLength(1); // what a runner's reader keeps
  });

  it('also after a good send of the whole week: an update to one runner replaces the record', async () => {
    week('draft');
    await send(['a', 'b', 'c'], { wholeWeek: true });
    expect(status()).toBe('pushed');
    h.fail = ['a'];
    await send(['a']);
    expect(status()).toBe('pushed');
  });

  it('a first send of a draft week leaves it a draft', async () => {
    week('draft'); h.fail = ['a', 'b', 'c'];
    await send(['a', 'b', 'c'], { wholeWeek: true });
    expect(status()).toBe('draft');
  });

  it('publishing that lands while the send is failing stands', async () => {
    week('draft'); h.fail = ['a']; h.during = () => { db.tables.weekly_plans[0].status = 'pushed'; };
    await send(['a']);
    expect(status()).toBe('pushed');
  });
});

describe('a send that reached somebody writes the status as before', () => {
  it('a draft goes up; one day of a published week is still "partial"', async () => {
    week('draft');
    expect(await send(['a'])).not.toHaveProperty('takenBack');
    expect(status()).toBe('partial');
    week('pushed');
    await send(['a']);
    expect(status()).toBe('partial');
  });
});

describe('a week taken back while the send ran', () => {
  it('stays taken back, and the answer says so', async () => {
    week('pushed'); h.during = async () => { h.during = null; await unpublish(db.client as never, WEEK); };
    expect(await send(['a', 'b'], { wholeWeek: true })).toMatchObject({ takenBack: true });
    expect(status()).toBe('draft');
  });
});

describe('a send to a week that is not up', () => {
  it('a resend that failed for everyone does not put a week taken back up again', async () => {
    week('draft');
    await send(['a', 'b', 'c'], { wholeWeek: true });
    await unpublish(db.client as never, WEEK);
    expect(status()).toBe('draft');
    h.fail = ['a'];
    await send(['a'], { resend: true }); // the record still says b and c have it
    expect(status()).toBe('draft');
  });

  it.each(['draft', 'pushed'])('the week could not be read: nothing is sent, and a %s row stays', async (st) => {
    week(st);
    const from = db.client.from.bind(db.client);
    let reads = 0;
    db.client.from = ((t: string) => {
      if (t === 'weekly_plans' && reads++ === 0) {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: { message: 'timeout' } }) };
        return q;
      }
      return from(t);
    }) as never;
    const during = vi.fn(); h.during = during;
    const body = await send(['a']);
    expect(body).toMatchObject({ code: 'unavailable' });
    expect(body.results).toBeUndefined();
    expect(during).not.toHaveBeenCalled();
    expect(status()).toBe(st);
  });
});

describe('the web planner, which writes a status of its own after the send', () => {
  it('writes none when nobody got it, there is no answer about anybody, or the week was taken back', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/(app)/dashboard/plan/new/page.tsx'), 'utf8');
    const run = page.slice(page.indexOf('const runPush ='), page.indexOf('const executePush ='));
    expect(run).toMatch(/if \(!allResults\.length \|\| newStatus === 'draft' \|\| takenBackRef\.current\) return;\s+const statusRes = await fetch\('\/api\/plans'/);
    expect(page).toMatch(/takenBackRef\.current = data\.takenBack === true;/);
  });

  it('a coach who saves a published week as a draft still gets a draft', async () => {
    week('pushed');
    const res = await PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify({ plan_id: 'p', status: 'draft', parsed_workouts: { workouts: [workout] } }) }) as never);
    expect(res.status).toBe(200);
    expect(status()).toBe('draft');
  });
});

describe('a draft sent straight to the watches is up, so the board has it at once', () => {
  it('the saved copies of the plans are dropped', async () => {
    week('draft');
    await send(['a', 'b', 'c'], { wholeWeek: true });
    expect([status(), h.dropped]).toEqual(['pushed', ['weekly-plans']]);
  });
  it('they could not be dropped: the send is a send all the same', async () => {
    week('draft'); h.dropFails = true;
    const body = await send(['a', 'b', 'c'], { wholeWeek: true });
    expect([status(), body.results.map((r: { status: string }) => r.status)]).toEqual(['pushed', ['success', 'success', 'success']]);
  });
  it('nobody got it: nothing is dropped', async () => {
    week('draft'); h.fail = ['a', 'b', 'c'];
    await send(['a', 'b', 'c'], { wholeWeek: true });
    expect(h.dropped).toEqual([]);
  });
});
