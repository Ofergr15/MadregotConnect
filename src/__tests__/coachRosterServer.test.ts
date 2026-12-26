import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * lib/coach/roster-server — the query layer behind GET /api/coach/roster.
 * The real computeRoster runs against the in-memory PostgREST stand-in; the
 * tables it reads are seeded per test, and the ones it only reads behind a
 * fallback (academy_settings, notification_routing, feature_flags) are left
 * out, so the "migration not pasted" path is the one taken.
 *
 * Fixed clock: Wednesday 2026-12-16, noon in Israel. Plan week = Sunday
 * 2026-12-13, activity week = Monday 2026-12-14.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr',
    'activity_type', 'source', 'laps', 'executed_workout', 'elevation_gain'],
  workout_feedback: ['athlete_id', 'pain', 'pain_detail', 'difficulty', 'created_at'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  athlete_lists: ['id', 'name', 'note', 'created_at'],
  athlete_list_members: ['list_id', 'athlete_id'],
  // What tells a sent week from a draft (lib/plans/given-plan.ts).
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
  workout_deliveries: ['plan_id'],
  app_settings: ['key', 'value'],
};

let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { computeRoster, readAthletes, readLists, isRosterMember } = await import('@/lib/coach/roster-server');

const NOW = new Date('2026-12-16T10:00:00Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const C = 'aaaaaaaa-0000-4000-8000-000000000003';

const easy = (dayOfWeek: number, name: string, km = 10) => ({
  dayOfWeek, name, distanceMinKm: km, distanceMaxKm: km,
  steps: [{ type: 'active', durationType: 'distance', durationValue: km * 1000 }],
});
const SHARED_WEEK = { workouts: [easy(0, 'Sun easy'), easy(1, 'Mon easy'), easy(3, 'Wed easy'), easy(5, 'Fri easy')] };

const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `Runner ${id.slice(-1)}`, avatar_url: null, group_id: 'g1', is_academy: false,
  created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null,
  ...over,
});
const run = (id: string, athleteId: string, day: string, meters: number) => ({
  id, athlete_id: athleteId, start_time: `${day}T06:00:00Z`, distance: meters, duration: meters * 0.3, moving_duration: null,
  average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin', laps: null, executed_workout: null, elevation_gain: 0,
});

function seed() {
  mem = createMemoryDb({ schema: SCHEMA });
  // No boards were drawn: a draft with no images is not a sent week (given-plan.ts).
  Object.assign(mem.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' }, { id: 'g2', name: 'Group 2' });
  mem.tables.weekly_plans.push({ id: 'p-shared', coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: '2026-12-13', parsed_workouts: SHARED_WEEK, created_at: '2026-12-10T00:00:00Z' });
}

beforeEach(seed);

describe('readAthletes / readLists — the migration-186 fallbacks', () => {
  it('reads availability when the columns exist', async () => {
    mem.tables.athletes.push(athlete(A, { availability: 'injured' }));
    const out = await readAthletes(mem.client);
    expect(out.availability).toBe(true);
    expect(out.rows[0]).toMatchObject({ id: A, availability: 'injured', groups: { name: 'Group 1' } });
  });

  it('availability that was not read is told apart from columns that are not there; the list is still there', async () => {
    mem = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.columns?.includes('availability') ? { code: '57014', message: 'down' } : null) });
    mem.tables.athletes.push(athlete(A));
    const out = await readAthletes(mem.client);
    expect(out).toMatchObject({ availability: false, availabilityError: { code: '57014' } });
    expect(out.rows).toHaveLength(1);
  });

  it('without the availability columns everyone is read, flagged unavailable', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => !c.startsWith('availability')) } });
    mem.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'x', status: 'active' }, { id: B, coach_id: COACH_ID, name: 'y', status: 'left' });
    const out = await readAthletes(mem.client);
    expect(out.availability).toBe(false);
    expect(out).not.toHaveProperty('availabilityError');
    expect(out.rows.map((r) => r.id)).toEqual([A]);
  });

  it('readLists is null when either list table is missing', async () => {
    const { athlete_list_members: _drop, ...noMembers } = SCHEMA;
    mem = createMemoryDb({ schema: noMembers });
    expect(await readLists(mem.client)).toBeNull();
    const { athlete_lists: _drop2, ...noLists } = SCHEMA;
    mem = createMemoryDb({ schema: noLists });
    expect(await readLists(mem.client)).toBeNull();
  });

  it('readLists returns lists in creation order with their members', async () => {
    mem.tables.athlete_lists.push({ id: 'l2', name: 'B', note: null, created_at: '2026-02-01' }, { id: 'l1', name: 'A', note: 'n', created_at: '2026-01-01' });
    mem.tables.athlete_list_members.push({ list_id: 'l1', athlete_id: A });
    const out = await readLists(mem.client);
    expect(out!.lists.map((l) => l.id)).toEqual(['l1', 'l2']);
    expect(out!.members).toEqual([{ list_id: 'l1', athlete_id: A }]);
  });

  it('isRosterMember drops only an explicit approved=false', () => {
    expect(isRosterMember({ approved: false })).toBe(false);
    expect(isRosterMember({ approved: true })).toBe(true);
    expect(isRosterMember({ approved: null })).toBe(true);
  });
});

describe('computeRoster', () => {
  it('meta: the weeks around a mid-week day', async () => {
    const r = await computeRoster(mem.client, { now: NOW });
    expect(r.meta).toMatchObject({
      today: '2026-12-16', planWeek: '2026-12-13', activityWeek: '2026-12-14', nextPlanWeek: '2026-12-20',
      bandWeeks: ['2026-11-29', '2026-12-06', '2026-12-13'], listsAvailable: true, availabilityAvailable: true,
    });
    expect(r.runners).toEqual([]);
    expect(r.nextWeekPublished).toBe(false);
  });

  it.each([['on', true], ['off', false]])('a run with no distance for half of the time, the switch %s', async (_n, on) => {
    mem = createMemoryDb({ schema: { ...SCHEMA, feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'] } });
    const seeded = mem;
    seeded.tables.groups.push({ id: 'g1', name: 'Group 1' });
    seeded.tables.weekly_plans.push({ id: 'p-shared', coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: '2026-12-13', parsed_workouts: SHARED_WEEK, created_at: '2026-12-10T00:00:00Z' });
    Object.assign(seeded.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
    if (on) seeded.tables.feature_enablements.push({ feature: 'run_no_distance_half_time', scope_type: 'club', scope_id: '*', enabled: true });
    const noKm = { duration: 1800, average_pace: null, activity_type: 'treadmill_running' };
    seeded.tables.athletes.push(athlete(A), athlete(B));
    seeded.tables.athlete_activities.push(
      { ...run('r1', A, '2026-12-13', 0), ...noKm }, { ...run('r2', A, '2026-12-14', 0), ...noKm, distance: null },
      { ...run('r3', B, '2026-12-13', 0), ...noKm }, // and nothing on Monday
    );
    const r = await computeRoster(seeded.client, { now: NOW });
    const of = (id: string) => r.runners.find((x) => x.id === id)!;
    expect(of(A).weekExec).toEqual({ done: 2, of: 2, pct: on ? null : 0 });
    expect(of(A).accuracy.at(-1)).toMatchObject({ pct: on ? null : 0, done: 2, of: 2 });
    expect(of(B).weekExec).toEqual({ done: 1, of: 2, pct: 0 });
  });

  it('the strip, the week so far and the last run of one runner', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      run('r1', A, '2026-12-13', 10000), // Sunday, as planned
      run('r2', A, '2026-12-15', 5000), // Tuesday, not planned
    );
    const r = await computeRoster(mem.client, { now: NOW });
    const a = r.runners[0];
    expect(a.strip.map((d) => d.date)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
    const states = a.strip.map((d) => d.s);
    expect(['done', 'partial']).toContain(states[0]);
    expect(states.slice(1)).toEqual(['missed', 'extra', 'today', 'rest', 'future', 'rest']);
    expect(a.strip[0]).toMatchObject({ km: 10, plannedKm: 10, name: 'Sun easy' });
    expect(a.strip[2]).toMatchObject({ km: 5, plannedKm: 0, name: null });
    // Sunday and Monday are judged; today (not run yet) is not.
    expect(a.weekExec).toMatchObject({ done: 1, of: 2 });
    expect(a.planKm).toBe(15);
    expect(a.toDateTarget).toBe(30);
    expect(a.weekTarget).toBe(40);
    expect(a.lastRun).toBe('2026-12-15');
    expect(a).toMatchObject({ plannedToday: true, ranToday: false, todayName: 'Wed easy', squad: 1, groupId: 'g1', isNew: false });
    expect(r.squads).toEqual([expect.objectContaining({ squad: 1, groupId: 'g1' })]);
    expect(r.club.todaySession).toBe('Wed easy');
    expect(r.club.runners).toBe(1);
  });

  it('sessions missed while out are no streak: it counts from the day they came back', async () => {
    mem.tables.weekly_plans.push({ id: 'p-last', coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: '2026-12-06', parsed_workouts: SHARED_WEEK, created_at: '2026-12-03T00:00:00Z' });
    // Missed: Sun 6, Mon 7, Wed 9, Fri 11, Sun 13, Mon 14.
    const streak = async (over: Record<string, unknown>, opts: { week?: string } = {}) => {
      mem.tables.athletes.splice(0, 9, athlete(A, over));
      return (await computeRoster(mem.client, { now: NOW, ...opts })).runners[0].missedRun;
    };
    expect(await streak({ availability_since: null })).toBe(6); // never changed it: as before
    expect(await streak({ availability_since: '2026-12-14T07:00:00Z' })).toBe(1);
    expect(await streak({ availability_since: '2026-12-15T07:00:00Z' })).toBe(0);
    expect(await streak({ availability_since: '2026-06-01T07:00:00Z' })).toBe(6);
    // The later of the two days counts.
    expect(await streak({ availability_since: '2026-12-08T07:00:00Z', created_at: '2026-12-13T07:00:00Z' })).toBe(2);
    // A week that closed before they came back is read as it was.
    expect(await streak({ availability_since: '2026-12-14T07:00:00Z' }, { week: '2026-12-06' })).toBe(4);
  });

  it('joined in the middle of the week: by the approval, as the runner\'s own summary; an earlier session they did stays', async () => {
    const read = async (over: Record<string, unknown>) => {
      mem.tables.athletes.splice(0, 9, athlete(A, over));
      const r = (await computeRoster(mem.client, { now: NOW })).runners[0];
      return { joined: r.joined, missed: r.missedRun, of: r.weekExec.of, done: r.weekExec.done, strip: r.strip.slice(0, 3).map((d) => d.s) };
    };
    // Planned on Sunday, Monday and Wednesday (today). Approved on Tuesday, a week after signing up.
    const late = { created_at: '2026-12-08T07:00:00Z', approved_at: '2026-12-15T07:00:00Z' };
    expect(await read(late)).toEqual({ joined: '2026-12-15', missed: 0, of: 0, done: 0, strip: ['rest', 'rest', 'rest'] });
    // An old member approved again: every day counts, as before.
    expect(await read({ approved_at: '2026-12-15T07:00:00Z' })).toMatchObject({ joined: '2026-01-01', missed: 2, of: 2 });
    mem.tables.athlete_activities.push({ ...run('ride', A, '2026-12-14', 30000), activity_type: 'cycling' }); // no run: not that day's session
    expect(await read(late)).toMatchObject({ missed: 0, of: 0 });
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000));
    expect(await read(late)).toEqual({ joined: '2026-12-15', missed: 0, of: 1, done: 1, strip: ['done', 'extra', 'rest'] });
  });

  it('an individual plan beats the shared one for that runner only', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B));
    mem.tables.weekly_plans.push({ id: 'p-own', coach_id: COACH_ID, athlete_id: A, status: 'pushed', week_start_date: '2026-12-13', parsed_workouts: { workouts: [easy(2, 'Tue own', 6)] }, created_at: '2026-12-11T00:00:00Z' });
    const r = await computeRoster(mem.client, { now: NOW });
    const a = r.runners.find((x) => x.id === A)!;
    const b = r.runners.find((x) => x.id === B)!;
    expect(a.weekTarget).toBe(6);
    expect(a.strip[2]).toMatchObject({ name: 'Tue own', s: 'missed' });
    expect(b.weekTarget).toBe(40);
  });

  it('an individual week that was taken back is not graded: the club week is theirs again', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.weekly_plans.push({ id: 'p-own', coach_id: COACH_ID, athlete_id: A, status: 'draft', week_start_date: '2026-12-13', parsed_workouts: { workouts: [easy(2, 'Tue own', 6)] }, created_at: '2026-12-11T00:00:00Z' });
    mem.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'p-own', state: 'unpublished', week_start: '2026-12-13', athlete_id: A, published_at: '2026-12-11T00:00:00Z', source: { takenBackAt: '2026-12-12T00:00:00Z' } });
    expect((await computeRoster(mem.client, { now: NOW })).runners[0].weekTarget).toBe(40);
  });

  it('sessions before the runner joined are not theirs to miss', async () => {
    mem.tables.athletes.push(athlete(C, { created_at: '2026-12-15T08:00:00Z' }));
    const r = await computeRoster(mem.client, { now: NOW });
    const c = r.runners[0];
    expect(c.isNew).toBe(true);
    expect(c.strip.slice(0, 2).map((d) => d.s)).toEqual(['rest', 'rest']);
    expect(c.weekExec).toMatchObject({ done: 0, of: 0, pct: null });
  });

  it('pain: the latest report within 14 days, with the spot and a repeat', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B));
    mem.tables.workout_feedback.push(
      { athlete_id: A, pain: true, pain_detail: 'ברך ימין', difficulty: 7, created_at: '2026-12-14T08:00:00Z' },
      { athlete_id: A, pain: true, pain_detail: 'ברך ימין', difficulty: 5, created_at: '2026-12-05T08:00:00Z' },
      { athlete_id: B, pain: true, pain_detail: 'ברך', difficulty: 5, created_at: '2026-11-20T08:00:00Z' }, // > 14 days
      { athlete_id: B, pain: false, pain_detail: null, difficulty: 3, created_at: '2026-12-15T08:00:00Z' },
    );
    const r = await computeRoster(mem.client, { now: NOW });
    const a = r.runners.find((x) => x.id === A)!;
    expect(a.pain).toMatchObject({ date: '2026-12-14', detail: 'ברך ימין', rpe: 7, repeat: true });
    expect(a.pain!.where).toContain('ברך');
    expect(r.runners.find((x) => x.id === B)!.pain).toBeNull();
  });

  it('an out runner carries no run flags, and unapproved / other-coach members are not on it', async () => {
    mem.tables.athletes.push(
      athlete(A, { availability: 'injured', availability_set_by: 'coach' }),
      athlete(B, { approved: false }),
      athlete(C, { coach_id: 'someone-else' }),
    );
    const r = await computeRoster(mem.client, { now: NOW });
    expect(r.runners.map((x) => x.id)).toEqual([A]);
    expect(r.runners[0]).toMatchObject({ availability: 'injured', availabilitySetBy: 'coach', missedRun: 0, offBand: null, slowBand: null });
  });

  it('lists: counts only roster members; onlyAthleteId narrows the runners', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B), athlete(C, { approved: false }));
    mem.tables.athlete_lists.push({ id: 'l1', name: 'Marathon', note: null, created_at: '2026-01-01' });
    mem.tables.athlete_list_members.push({ list_id: 'l1', athlete_id: A }, { list_id: 'l1', athlete_id: B }, { list_id: 'l1', athlete_id: C });
    const all = await computeRoster(mem.client, { now: NOW });
    expect(all.lists).toEqual([{ id: 'l1', name: 'Marathon', note: null, count: 2 }]);
    expect(all.runners.find((x) => x.id === A)!.lists).toEqual(['l1']);
    const one = await computeRoster(mem.client, { now: NOW, onlyAthleteId: B });
    expect(one.runners.map((x) => x.id)).toEqual([B]);
    expect(one.lists[0].count).toBe(1);
  });

  it('next week published, and routing answers null roles without the routing table', async () => {
    mem.tables.weekly_plans.push({ id: 'p-next', coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: '2026-12-20', parsed_workouts: SHARED_WEEK, created_at: '2026-12-15T00:00:00Z' });
    const r = await computeRoster(mem.client, { now: NOW });
    expect(r.nextWeekPublished).toBe(true);
    expect(r.routing.length).toBeGreaterThan(0);
    expect(r.routing.every((x) => x.roles === null)).toBe(true);
  });

  describe('a club week that is only a draft', () => {
    const plan = (id: string, week: string, status: string, km: number, created: string) => mem.tables.weekly_plans.push({
      id, coach_id: COACH_ID, athlete_id: null, status, week_start_date: week, parsed_workouts: { workouts: [easy(0, `Sun ${km}`, km)] }, created_at: `${created}T00:00:00Z`,
    });

    it.each([['draft', false], ['pushed', true], ['partial', true]])('next week %s: published = %s', async (status, published) => {
      plan('p-next', '2026-12-20', status, 10, '2026-12-15');
      expect((await computeRoster(mem.client, { now: NOW })).nextWeekPublished).toBe(published);
    });

    it('a newer draft beside a published week: the published one is graded', async () => {
      mem.tables.weekly_plans = [];
      mem.tables.athletes.push(athlete(A));
      plan('p-old', '2026-12-13', 'pushed', 10, '2026-12-10');
      plan('p-new', '2026-12-13', 'draft', 30, '2026-12-14');
      mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000));
      const r = await computeRoster(mem.client, { now: NOW });
      expect(r.runners[0].weekExec).toMatchObject({ done: 1, of: 1 });
    });

    it('a week that was sent and is being edited is still published (lib/plans/given-plan.ts)', async () => {
      plan('p-next', '2026-12-20', 'draft', 10, '2026-12-15');
      mem.tables.workout_deliveries.push({ plan_id: 'p-next' });
      expect((await computeRoster(mem.client, { now: NOW })).nextWeekPublished).toBe(true);
    });
  });

  it('a past week is closed: every day of it is judged, and accuracy covers weeksBack weeks', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.weekly_plans.push({ id: 'p-prev', coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: '2026-12-06', parsed_workouts: SHARED_WEEK, created_at: '2026-12-01T00:00:00Z' });
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-06', 10000));
    const r = await computeRoster(mem.client, { now: NOW, week: '2026-12-08', weeksBack: 5 });
    expect(r.meta).toMatchObject({ planWeek: '2026-12-06', today: '2026-12-12' });
    const a = r.runners[0];
    expect(a.weekExec).toMatchObject({ done: 1, of: 4 });
    expect(a.strip.some((d) => d.s === 'today' || d.s === 'future')).toBe(false);
    expect(a.accuracy.map((w) => w.week)).toEqual(['2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06']);
    expect(a.accuracy[4]).toMatchObject({ done: 1, of: 4 });
    expect(a.accuracy[0]).toMatchObject({ pct: null, of: 0 });
  });

  it('without the availability columns everyone reads as active', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => !c.startsWith('availability')) } });
    mem.tables.groups.push({ id: 'g1', name: 'Group 1' });
    const { availability: _a, availability_set_by: _b, ...row } = athlete(A);
    mem.tables.athletes.push(row);
    const r = await computeRoster(mem.client, { now: NOW });
    expect(r.meta.availabilityAvailable).toBe(false);
    expect(r.runners[0]).toMatchObject({ availability: 'active', availabilitySetBy: null });
  });
});
