import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { TIMEOUT } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';

/**
 * R119-02: a quiet publish of a trainee's week is two requests, and the app decides the second one, the send to the
 * watch, from what the server says about the trainee's Garmin. A failed read said "0 watches": published, never sent,
 * and nobody told.
 */

const sent: string[] = [];
let db: ReturnType<typeof createMemoryDb>;
/** How many reads of the publish counts fail. */
let failing = 0;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string } }) => { sent.push(o.athlete.id); return { status: 'success' }; } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
const told: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async (l: Array<{ athleteId: string }>) => { told.push(...l.map((x) => x.athleteId)); } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));

const S = await import('@/lib/plan-builder/server');

const W = '2026-12-27', RUNNER = 'trainee';
const WEEK = { workouts: [{ dayOfWeek: 0, name: 'easy', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1800, targetType: 'no_target' }] }] } as never;

beforeEach(() => {
  sent.length = 0; told.length = 0; failing = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at', 'release_requested_by', 'release_requested_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs', 'is_test_account', 'dob', 'birth_date', 'role', 'coach_id'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    },
    fail: (q) => (q.table === 'athletes' && q.columns?.includes('has_garmin') && failing > 0 && failing-- > 0 ? TIMEOUT : null),
  });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'Group 1', pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  db.tables.athletes.push({ id: RUNNER, name: 'T', status: 'active', garmin_auth: {}, is_academy: true, group_id: 'g1', coach_id: COACH_ID });
});

const publishQuietly = async () => S.publishVersion(db.client, await S.saveDraft(db.client, W, WEEK, 'coach', RUNNER), S.defaultOpts({ notify: false, push: false }), 'coach');

describe('the publish says that a watch was left out', () => {
  it('published with the watch off: nothing sent, and one Garmin that did not get it', async () => {
    expect(await publishQuietly()).toMatchObject({ planId: expect.any(String), pushed: 0, garmin: 1 });
    expect(sent).toEqual([]);
    expect(told).toEqual([]);
  });

  it('no Garmin linked: nobody was left out', async () => {
    db.tables.athletes[0].garmin_auth = null;
    expect(await publishQuietly()).toMatchObject({ pushed: 0, garmin: 0 });
  });
});

describe('the week read after it', () => {
  it('the counts were not read: a mark, never "0 watches", and the published week is still there', async () => {
    await publishQuietly();
    failing = 2;
    const s = await S.weekState(db.client, W, 'coach', RUNNER);
    expect(s).toMatchObject({ audience: null, audienceUnread: true, published: { state: 'published', plan_id: expect.any(String) } });
    expect(sent).toEqual([]);
  });

  it('one bad moment: the second try is the answer', async () => {
    failing = 1;
    const s = await S.weekState(db.client, W, 'coach', RUNNER);
    expect(s.audience).toEqual({ runners: 1, garmin: 1, academy: 1 });
    expect(s).not.toHaveProperty('audienceUnread');
  });
});
