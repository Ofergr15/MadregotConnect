import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** lib/week-setup/server.ts on an in-memory database (round 6, task 169). */
const pushes: Array<{ athleteId: string; url: string }> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; url: string }) => { pushes.push(p); return { delivered: 1 }; } }));
vi.mock('@/lib/notifications/approval-server', () => ({ loadApprovals: async () => ({ mode: 'off' }), qualityOf: async () => null }));
vi.mock('@/lib/quality-session/photos-server', () => ({ readFolderLedger: async () => ({ '2026-11-24': { id: 'f1', name: 'x' } }), folderName: (d: string) => `folder ${d}` }));
vi.mock('@/lib/surveys', () => ({ pollsOfWeek: async () => [] }));
const W = await import('@/lib/week-setup/server');
const { COACH_ID } = await import('@/lib/constants');

let db: ReturnType<typeof createMemoryDb>;
let unread = false;
const WEEK = '2026-11-22'; // Sunday
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-22T10:00:00Z') }); // week records older than 35 days are dropped
  pushes.length = 0; unread = false;
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      workout_deliveries: ['id', 'plan_id', 'status'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
      activity_plan_matches: ['weekly_plan_id', 'workout_key'],
      day_sessions: ['session_date', 'title', 'start_time', 'quality', 'nutrition'],
      program_weeks: ['week_number', 'week_start_date', 'training_pdf_url', 'nutrition_pdf_url'],
      scheduled_notifications: ['id', 'url', 'status', 'last_sent_at', 'kind', 'title_he', 'title_en', 'body_he', 'scheduled_at', 'next_run_at', 'audience_type', 'audience_id', 'schedule_type'],
      athletes: ['id', 'name', 'role', 'extra_roles', 'is_super_user'],
      groups: ['id', 'name', 'coach_id', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
    },
    fail: (q) => (unread && q.table === 'workout_deliveries' ? { message: 'timeout' } : null),
  });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
});

describe('settings', () => {
  it('readSetting parses JSON strings and objects, falls back on missing or broken values', async () => {
    db.tables.app_settings.push({ key: 's', value: '{"a":1}' }, { key: 'o', value: { b: 2 } }, { key: 'bad', value: '{nope' });
    expect(await W.readSetting(db.client, 's', null)).toEqual({ a: 1 });
    expect(await W.readSetting(db.client, 'o', null)).toEqual({ b: 2 });
    expect(await W.readSetting(db.client, 'bad', 'fb')).toBe('fb');
    expect(await W.readSetting(db.client, 'none', 'fb')).toBe('fb');
  });

  it('writeSetting upserts by key', async () => {
    await W.writeSetting(db.client, 'k', { v: 1 });
    await W.writeSetting(db.client, 'k', { v: 2 });
    expect(db.tables.app_settings).toHaveLength(1);
    expect(await W.readSetting(db.client, 'k', null)).toEqual({ v: 2 });
  });
});

describe('the week log', () => {
  it('logWeek appends with the actor, trims the detail, ignores a bad week', async () => {
    await W.logWeek(db.client, WEEK, { athleteId: 'a1', name: ' Ofer ' }, 'workouts', 'plan_uploaded' as never, 'x'.repeat(200));
    await W.logWeek(db.client, WEEK, null, 'polls', 'skipped' as never);
    await W.logWeek(db.client, 'not-a-week', null, 'polls', 'skipped' as never);
    const log = await W.loadWeekLog(db.client, WEEK);
    expect(log.map((e) => [e.by, e.name, e.step])).toEqual([['a1', 'Ofer', 'workouts'], [null, 'מדרגות', 'polls']]);
    expect(log[0].detail).toHaveLength(120);
    expect(await W.loadWeekLog(db.client, '2026-01-04')).toEqual([]);
  });

  it('whoOf names the caller, or the club for nobody', async () => {
    db.tables.athletes.push({ id: 'a1', name: 'Dana', role: 'admin', extra_roles: null, is_super_user: false });
    expect(await W.whoOf(db.client, 'a1')).toEqual({ athleteId: 'a1', name: 'Dana' });
    expect(await W.whoOf(db.client, 'ghost')).toEqual({ athleteId: 'ghost', name: 'מדרגות' });
    expect(await W.whoOf(db.client, null)).toEqual({ athleteId: null, name: 'מדרגות' });
  });

  it('tellWeekAdmins pushes to every admin and super user but the actor', async () => {
    db.tables.athletes.push(
      { id: 'a1', name: 'Admin', role: 'admin', extra_roles: null, is_super_user: false },
      { id: 'a2', name: 'Owner', role: 'runner', extra_roles: null, is_super_user: true },
      { id: 'a3', name: 'Coach', role: 'coach', extra_roles: null, is_super_user: false },
    );
    expect(await W.tellWeekAdmins(db.client, WEEK, 'a1', { title: 't', body: 'b' })).toBe(1);
    expect(pushes).toEqual([expect.objectContaining({ athleteId: 'a2', url: `/dashboard/week?week=${WEEK}` })]);
  });

  it('weekStartOf is the Sunday', () => {
    expect(W.weekStartOf('2026-11-26')).toBe(WEEK);
    expect(W.weekStartOf('2026-11-22T10:00:00Z')).toBe(WEEK);
  });
});

describe('loadWeek', () => {
  it('an empty week: no plan, default team days, week number 1, nothing ready', async () => {
    const w = await W.loadWeek(db.client, WEEK);
    expect(w.plan).toEqual({ status: 'none', createdAt: null, newestStatus: 'none', delivered: false });
    expect(w.teamDays).toEqual([2, 5]);
    expect(w.days).toHaveLength(7);
    expect(w.days[2].team).toBe(true);
    expect(w.weekNumber).toBe(1);
    expect(w.watches).toBeNull();
    expect(w.approvalMode).toBe('off');
    expect(w.folders).toEqual({ '2026-11-24': { id: 'f1', name: 'x' } });
  });

  it('reads the pushed plan on the middle lane, day sessions, PDFs, the quality pick and the staff', async () => {
    db.tables.weekly_plans.push(
      { coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', created_at: '2026-11-20T00:00:00Z', parsed_workouts: {} },
      { coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-11-21T00:00:00Z', parsed_workouts: { group2: { workouts: [{ dayOfWeek: 2, name: 'Tempo', expectedDistanceM: 12_340 }, { dayOfWeek: 6, name: 'Easy', optional: true }] } } },
    );
    db.tables.day_sessions.push({ session_date: '2026-11-24', title: 'Track', start_time: '05:30:00', quality: true, nutrition: [{ when: 'before', text: 'gel' }] });
    db.tables.program_weeks.push({ week_number: 7, week_start_date: '2026-11-08', training_pdf_url: null, nutrition_pdf_url: null });
    db.tables.app_settings.push(
      { key: 'reminder_config', value: JSON.stringify({ teamDays: [2, 4], workoutHour: 6 }) },
      { key: 'quality_plan_days', value: JSON.stringify({ [WEEK]: [4] }) },
    );
    db.tables.athletes.push(
      { id: 's1', name: 'Coach', role: 'coach', extra_roles: null, is_super_user: false },
      { id: 's2', name: 'test admin', role: 'admin', extra_roles: null, is_super_user: false },
      { id: 's3', name: 'Owner', role: 'runner', extra_roles: null, is_super_user: true },
    );
    db.tables.groups.push({ id: 'g1', name: 'A', coach_id: COACH_ID, created_at: '2026-01-01' });

    const w = await W.loadWeek(db.client, WEEK);
    expect(w.plan.status).toBe('pushed');
    expect(w.days[2].sessions).toEqual([expect.objectContaining({ name: 'Tempo', km: 12.3, optional: false })]);
    expect(w.days[6].sessions[0].optional).toBe(true);
    expect(w.days[2].daySession).toEqual({ title: 'Track', startTime: '05:30', quality: true, nutrition: [{ when: 'before', text: 'gel' }] });
    expect(w.teamDays).toEqual([2, 4]);
    expect(w.workoutHour).toBe(6);
    // The hand pick wins over the day session's own quality flag.
    expect(w.qualityDays).toEqual([4]);
    expect(w.qualityPicked).toBe(true);
    // Two weeks after week 7.
    expect(w.weekNumber).toBe(9);
    expect(w.staff).toEqual([{ id: 's1', name: 'Coach', role: 'coach' }, { id: 's3', name: 'Owner', role: 'admin' }]);
    expect(w.groups).toEqual([{ id: 'g1', name: 'A' }]);
    expect(w.readiness).toBeTruthy();
  });

  it('"אימון חשוב" on for the club: the marks decide a marked week only; a week without marks keeps its pick and stays open', async () => {
    const plan = (over: object) => ({ coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-11-21T00:00:00Z', parsed_workouts: { group2: { workouts: [{ dayOfWeek: 2, name: 'Tempo', steps: [], ...over }] } } });
    db.tables.app_settings.push({ key: 'quality_plan_days', value: JSON.stringify({ [WEEK]: [4] }) });
    db.tables.feature_enablements.push({ feature: 'important_workout_mark', scope_type: 'club', scope_id: '*', enabled: true });
    db.tables.weekly_plans.push(plan({}));
    expect(await W.loadWeek(db.client, WEEK)).toMatchObject({ qualityDays: [4], qualityPicked: true, qualityByMarks: false });
    db.tables.weekly_plans.length = 0;
    db.tables.weekly_plans.push(plan({ important: true }));
    expect(await W.loadWeek(db.client, WEEK)).toMatchObject({ qualityDays: [2], qualityPicked: true, qualityByMarks: true });
    db.tables.feature_enablements.length = 0;
    expect(await W.loadWeek(db.client, WEEK)).toMatchObject({ qualityDays: [4], qualityByMarks: false });
  });

  it('a new week the server imports starts with marks only while the switch is on for the club', async () => {
    const { presetNewWeek } = await import('@/lib/plans/preset-marks-server');
    const week = { workouts: [{ dayOfWeek: 2, name: 'Easy', steps: [{ type: 'active' }] }, { dayOfWeek: 3, name: 'Easy', steps: [{ type: 'active' }] }] } as never;
    expect(await presetNewWeek(db.client, week)).toBe(week);
    db.tables.feature_enablements.push({ feature: 'important_workout_mark', scope_type: 'club', scope_id: '*', enabled: true });
    const marks = async () => (await presetNewWeek<{ workouts: Array<{ important?: boolean }> }>(db.client, week)).workouts.map((w) => w.important);
    expect(await marks()).toEqual([true, false]); // Tuesday is a group day by default
    db.tables.app_settings.push({ key: 'reminder_config', value: JSON.stringify({ teamDays: [3] }) });
    expect(await marks()).toEqual([false, true]);
  });

  it('the newest row\'s status beside the shown one: a newer draft is what a send to the watches takes', async () => {
    const row = (status: string, created_at: string) => ({ coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status, created_at, parsed_workouts: {} });
    db.tables.weekly_plans.push(row('pushed', '2026-11-20T00:00:00Z'), row('draft', '2026-11-21T00:00:00Z'));
    expect((await W.loadWeek(db.client, WEEK)).plan).toMatchObject({ status: 'pushed', newestStatus: 'draft' });
    db.tables.weekly_plans.push(row('pushed', '2026-11-22T00:00:00Z'));
    expect((await W.loadWeek(db.client, WEEK)).plan).toMatchObject({ status: 'pushed', newestStatus: 'pushed' });
  });

  it('a draft that was sent before is said to be one; a first draft is not', async () => {
    const row = { id: 'p-again', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', created_at: '2026-11-20T00:00:00Z', parsed_workouts: {} };
    db.tables.weekly_plans.push(row);
    expect((await W.loadWeek(db.client, WEEK)).plan.draftAgain).toBeUndefined();
    db.tables.weekly_plan_versions.push({ id: 'v1', plan_id: 'p-again', state: 'published', week_start: WEEK, athlete_id: null, published_at: '2026-11-20T10:00:00Z', source: null });
    expect((await W.loadWeek(db.client, WEEK)).plan).toMatchObject({ status: 'draft', newestStatus: 'draft', draftAgain: true });
    row.status = 'pushed';
    expect((await W.loadWeek(db.client, WEEK)).plan.draftAgain).toBeUndefined();
  });

  it('published without "also to the watches": the watches step is still open, until something of this plan arrived', async () => {
    db.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-11-20T00:00:00Z', parsed_workouts: {} });
    const now = async () => { const w = await W.loadWeek(db.client, WEEK); return [w.plan.status, w.plan.delivered, w.readiness.missing.includes('watches')]; };
    expect(await now()).toEqual(['pushed', false, true]);
    // Another plan's delivery, one that failed, and a record of a send are not it.
    db.tables.workout_deliveries.push({ id: 'd1', plan_id: 'other', status: 'success' }, { id: 'd2', plan_id: 'p1', status: 'failed' });
    db.tables.app_settings.push({ key: 'week_watch_results', value: JSON.stringify({ [WEEK]: { at: '2026-11-21T00:00:00Z', by: 'A', runners: { r1: { name: 'R', ok: true } } } }) });
    expect(await now()).toEqual(['pushed', false, true]);
    db.tables.workout_deliveries.push({ id: 'd3', plan_id: 'p1', status: 'success' });
    expect(await now()).toEqual(['pushed', true, false]);
    // Not read: neither, and the rest of the week is still shown.
    vi.spyOn(console, 'error').mockImplementation(() => {}); unread = true;
    expect(await now()).toEqual(['pushed', null, true]);
  });

  it('scheduled ones: the type, the pack, and a repeating one at its next send', async () => {
    const row = (id: string, x: object) => ({ id, url: '/dashboard', kind: 'custom', title_he: id, body_he: '', status: 'scheduled', last_sent_at: null, scheduled_at: null, audience_type: 'all', audience_id: null, schedule_type: 'once_at', ...x });
    db.tables.scheduled_notifications.push(
      row('weekly', { schedule_type: 'recurring', last_sent_at: '2026-11-18T07:00:00Z', next_run_at: '2026-11-25T07:00:00Z' }),
      row('pack', { audience_type: 'group', audience_id: 'g1', next_run_at: '2026-11-24T07:00:00Z' }),
      row('one', { audience_type: 'athlete', audience_id: 'a1', next_run_at: '2026-11-26T07:00:00Z' }),
      row('went', { status: 'sent', last_sent_at: '2026-11-23T07:05:00Z', next_run_at: '2026-11-23T07:00:00Z' }),
    );
    const by = Object.fromEntries((await W.loadWeek(db.client, WEEK)).timeline.filter((r) => r.stage === 'custom').map((r) => [r.id, r]));
    expect(by.weekly).toMatchObject({ schedule_type: 'recurring', date: '2026-11-25', state: 'scheduled', group: null });
    expect(by.pack).toMatchObject({ schedule_type: 'once_at', audience: 'group', group: 'g1' });
    // One person's id is not a pack.
    expect(by.one).toMatchObject({ audience: 'athlete', group: null });
    expect(by.went).toMatchObject({ state: 'sent', date: '2026-11-23' });
  });
});
