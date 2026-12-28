// "I did not run today" (/api/day-report, switch `day_report`): the runner's own day, no reason, no push. The real route, switch and staff screens over a
// database in memory. Made-up people.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

const FB = ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'created_at', 'edited_at', 'withdrawn_at', 'coach_last_read_at', 'athlete_last_read_at'];
let fails: (q: QueryLog) => boolean = () => false;
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'extra_roles', 'coach_id', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'email'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], groups: ['id', 'name'],
    workout_feedback: FB, workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'duration', 'start_time', 'laps'],
    pain_reports: ['id', 'athlete_id', 'area', 'created_at', 'status', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'seen_at', 'seen_by', 'resolved_at', 'withdrawn_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  unique: { workout_feedback: [['id']] },
  fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null),
});
const push = vi.hoisted(() => vi.fn());
let user: Record<string, unknown> | null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()),
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  requireAthlete: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: push, notifyAthletes: push, sendPushDetailed: push, sendPushLocalized: push, persistNotifications: push }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: push }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: () => {} }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ weeks: ['a'], byAthlete: new Map() }) }));
vi.mock('@/lib/coach/roster-server', () => ({ readLists: async () => null, computeRoster: async () => ({ runners: [{ id: 'me', lists: [], accuracy: [] }], meta: { today: DAY, activityWeek: DAY }, squads: [] }) }));

const route = await import('@/app/api/day-report/route');
const feedback = await import('@/app/api/workout-feedback/route');
const attention = await import('@/app/api/staff/attention/route');
const pulse = await import('@/app/api/coach/pulse/route');
const card = await import('@/app/api/coach/athlete/[id]/route');
const { loadNotes } = await import('@/lib/academy/coach-tools-server');
const { DAY_REPORT_BACK, DID_NOT_RUN } = await import('@/lib/feedback/day-report');
const { isWaiting } = await import('@/lib/feedback/waiting');

const DAY = '2026-12-28', NEXT = '2026-12-29';
const ME = { athleteId: 'me', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false, email: 'me@x.test' };
const STAFF = { ...ME, athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true };
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const answer = async (r: Response) => ({ status: r.status, ...(await r.json()) });
const get = async () => answer(await route.GET(new Request('http://x/api/day-report')));
const post = async (body: object = { date: DAY }) => answer(await route.POST(new Request('http://x/api/day-report', { method: 'POST', body: JSON.stringify(body) })));
const back = async (date = DAY) => answer(await route.DELETE(new Request(`http://x/api/day-report?date=${date}`, { method: 'DELETE' })));
const rows = () => db.tables.workout_feedback;
const flag = (on: boolean) => { db.tables.feature_enablements = on ? [{ feature: 'day_report', scope_type: 'club', scope_id: '*', enabled: true }] : []; };
const run = (day: string, o: object = {}) => db.tables.athlete_activities.push({ id: `run-${day}`, athlete_id: 'me', garmin_activity_id: 7, activity_type: 'running', distance: 5000, duration: 1500, start_time: `${day}T06:00:00Z`, ...o });
const asStaff = async <T,>(go: () => Promise<T>): Promise<T> => { const was = user; user = STAFF; try { return await go(); } finally { user = was; } };
const listed = () => asStaff(async () => (await answer(await feedback.GET(new Request('http://x/api/workout-feedback?list=1')))).items as Array<Record<string, unknown>>);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); at(`${DAY}T18:00:00+02:00`);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  user = ME; fails = () => false; push.mockClear();
  const who = (id: string, o: object = {}) => ({ id, name: id, status: 'active', approved: true, role: 'runner', coach_id: COACH_ID, is_academy: false, email: `${id}@x.test`, ...o });
  Object.assign(db.tables, { athletes: [who('me'), who('mate'), who('coach', { role: 'coach' })], workout_feedback: [], workout_feedback_messages: [], athlete_activities: [], academy_trainee_coaches: [], groups: [], pain_reports: [] });
  flag(true);
});
afterAll(() => { vi.useRealTimers(); });

describe('the switch off', () => {
  it('404 to each, and nothing is read or written', async () => {
    flag(false); const seen: string[] = []; fails = (q) => { seen.push(q.table); return false; };
    expect([(await get()).status, (await post()).status, (await back()).status, rows()]).toEqual([404, 404, 404, []]);
    expect(seen).not.toContain('workout_feedback');
  });
  it('the staff screens: an answer about no run with other words still waits, and the same words about a run too', async () => {
    flag(false);
    const f = { id: 'f', athleteId: 'me', createdAt: `${DAY}T10:00:00Z`, pain: null, wantsFeedback: null, coachReplyAt: null, messages: [] };
    expect([isWaiting({ ...f, activityId: null, comment: 'היה חם' }), isWaiting({ ...f, activityId: 7, comment: DID_NOT_RUN }), isWaiting({ ...f, comment: DID_NOT_RUN })]).toEqual([true, true, true]);
  });
});

describe('the runner', () => {
  it('reports, twice is one, takes it back, and reports again: one row all along, nobody is notified', async () => {
    expect(await get()).toEqual({ status: 200, date: DAY, notRun: false, ran: false });
    expect([await post(), await post(), (await get()).notRun]).toEqual([{ status: 200, date: DAY, notRun: true, ran: false }, expect.objectContaining({ notRun: true }), true]);
    expect(rows()).toMatchObject([{ athlete_id: 'me', comment: DID_NOT_RUN }]); expect(rows()[0].garmin_activity_id ?? null).toBeNull();
    expect([await back(), (await get()).notRun, rows().length, rows()[0].comment]).toEqual([expect.objectContaining({ status: 200, notRun: false }), false, 1, DAY_REPORT_BACK]);
    expect([(await post()).notRun, rows().length, rows()[0].comment, rows()[0].withdrawn_at]).toEqual([true, 1, DID_NOT_RUN, null]);
    expect(push).not.toHaveBeenCalled();
  });
  it('two presses at once: one row, and both are told that it stands', async () => {
    expect((await Promise.all([post(), post()])).map((r) => r.notRun)).toEqual([true, true]); expect(rows()).toHaveLength(1);
  });
  it('always about the caller: a name in the body changes nothing', async () => {
    await post({ date: DAY, athleteId: 'mate', athlete_id: 'mate' }); expect(rows().map((r) => r.athlete_id)).toEqual(['me']);
    user = { ...ME, athleteId: 'mate' }; expect((await get()).notRun).toBe(false); await back(); expect(rows()).toMatchObject([{ comment: DID_NOT_RUN }]);
  });
  it('a reason is refused and not kept', async () => {
    expect([await post({ date: DAY, reason: 'חולה' }), rows()]).toEqual([expect.objectContaining({ status: 400, code: 'no_reason' }), []]);
  });
  it.each([['yesterday', '2026-12-27', 409, 'day_closed'], ['tomorrow', NEXT, 409, 'day_closed'], ['no date', undefined, 400, 'bad_date']])('%s: refused', async (_n, date, status, code) => {
    expect([await post({ date }), rows()]).toEqual([expect.objectContaining({ status, code }), []]);
  });
  it('midnight in Israel closes the day: no report and no taking back, and the new day is empty', async () => {
    await post(); at(`${DAY}T22:00:30Z`); expect([(await post()).code, (await back()).code, rows()[0].comment]).toEqual(['day_closed', 'day_closed', DID_NOT_RUN]);
    expect(await get()).toMatchObject({ date: NEXT, notRun: false });
  });
  it('a run of today: no report; one that came after it is told, and it can be taken back', async () => {
    run('2026-12-27'); run(DAY, { activity_type: 'strength_training' }); expect((await get()).ran).toBe(false); await post();
    run(DAY, { id: 'late' }); expect(await get()).toMatchObject({ notRun: true, ran: true }); expect((await back()).notRun).toBe(false);
    expect([(await post()).code, rows()[0].comment]).toEqual(['ran', DAY_REPORT_BACK]);
  });
  it('not read or not written: 503, never "saved"', async () => {
    fails = (q) => q.table === 'athlete_activities'; expect([(await get()).code, (await post()).code, rows()]).toEqual(['not_read', 'not_saved', []]);
    fails = (q) => q.table === 'workout_feedback' && q.op === 'insert'; expect([(await post()).status, rows()]).toEqual([503, []]);
  });
  it('not signed in 401; somebody viewing as them: refused, nothing written', async () => {
    user = null; expect((await post()).status).toBe(401);
    user = { ...ME, viewingAsBy: 'a@x.test' }; expect([(await post()).status, (await get()).status, rows()]).toEqual([403, 403, []]);
  });
});

describe('the staff', () => {
  const pain = () => rows().push({ id: 'old', athlete_id: 'me', garmin_activity_id: 5, pain: true, pain_detail: 'ברך', difficulty: 6, comment: 'כאב', created_at: '2026-12-27T08:00:00Z' });
  const badge = () => asStaff(async () => (await answer(await attention.GET(new Request('http://x/api/staff/attention')))).total);
  it('in the list of answers, marked, and also once it was taken back; a runner gets no list', async () => {
    await post(); expect(await listed()).toMatchObject([{ athleteId: 'me', comment: DID_NOT_RUN, dayReport: 'not_run', activityId: null }]);
    await back(); expect(await listed()).toMatchObject([{ comment: DAY_REPORT_BACK, dayReport: 'cancelled' }]);
    user = { ...ME, athleteId: 'mate' }; expect((await feedback.GET(new Request('http://x/api/workout-feedback?list=1'))).status).toBe(403);
  });
  it('it asks for no answer: no dot, no line in the pulse, and an older pain is still the last answer', async () => {
    const pulseIds = () => asStaff(async () => (await answer(await pulse.GET(new Request('http://x/api/coach/pulse')))).attention.map((a: { when: string }) => a.when));
    const last = () => asStaff(async () => (await answer(await card.GET(new Request('http://x'), { params: Promise.resolve({ id: 'me' }) }))).staff.feedback);
    await post(); expect([await badge(), await pulseIds()]).toEqual([0, []]);
    pain(); expect([await badge(), await pulseIds(), await last()]).toEqual([1, ['2026-12-27T08:00:00Z'], expect.objectContaining({ pain: true, date: '2026-12-27' })]);
    expect(await loadNotes(db.client as never, ['me'], '2026-12-20T00:00:00Z')).toEqual({ me: [expect.objectContaining({ text: 'כאב · ברך' })] });
  });
  it('sixty of them take no place of an older answer in the runner card, and are no comments in the count', async () => {
    pain(); for (let i = 0; i < 60; i++) rows().push({ id: `d${i}`, athlete_id: 'me', garmin_activity_id: null, pain: null, comment: i % 2 ? DID_NOT_RUN : DAY_REPORT_BACK, created_at: `${DAY}T08:00:${String(i).padStart(2, '0')}Z` });
    const { staff } = await asStaff(async () => answer(await card.GET(new Request('http://x'), { params: Promise.resolve({ id: 'me' }) })));
    expect(staff.feedback).toMatchObject({ pain: true, date: '2026-12-27' });
    const { items, counts } = await asStaff(async () => answer(await feedback.GET(new Request('http://x/api/workout-feedback?list=1'))));
    expect([items.length, counts.total, counts.withComment]).toEqual([61, 61, 1]);
  });
  describe('the list is full', () => {
    const AT = Date.parse(`${DAY}T15:00:00Z`);
    /** `n` answers about a run and `d` day reports, one a minute, the day reports first: all newer than every answer. */
    const fill = (n: number, d: number, o: object = {}) => {
      const row = (id: string, min: number, more: object) => rows().push({ id, athlete_id: 'me', garmin_activity_id: null, pain: null, comment: null, created_at: new Date(AT - min * 60_000).toISOString(), ...more, ...o });
      for (let i = 0; i < d; i++) row(`d${i}`, i, { comment: i % 2 ? DID_NOT_RUN : DAY_REPORT_BACK });
      for (let i = 0; i < n; i++) row(`f${i}`, d + i, { garmin_activity_id: 1000 + i, comment: 'קל' });
    };
    const list = () => asStaff(async () => answer(await feedback.GET(new Request('http://x/api/workout-feedback?list=1'))));
    const reads = () => db.log.filter((q) => q.table === 'workout_feedback' && q.op === 'select').length;
    const ids = (items: Array<{ id: string }>, k: string) => items.map((i) => i.id).filter((x) => x.startsWith(k));

    it('day reports push no answer about a run out: 300 of these, and every day report of the same days, newest first', async () => {
      fill(320, 310); rows().push({ id: 'd-between', athlete_id: 'mate', garmin_activity_id: null, comment: DID_NOT_RUN, created_at: new Date(AT - 500 * 60_000).toISOString() });
      rows().push({ id: 'd-older', athlete_id: 'mate', garmin_activity_id: null, comment: DID_NOT_RUN, created_at: new Date(AT - 625 * 60_000).toISOString() });
      const { items, counts } = await list();
      expect([ids(items, 'f').length, ids(items, 'f').at(-1), ids(items, 'd').length, items.length, counts.total, counts.withComment]).toEqual([300, 'f299', 311, 611, 611, 300]);
      expect(items.map((i: { createdAt: string }) => i.createdAt)).toEqual(items.map((i: { createdAt: string }) => i.createdAt).sort().reverse());
      expect(new Set(items.map((i: { id: string }) => i.id)).size).toBe(611);
      expect(rows().filter((r) => r.coach_last_read_at).length).toBe(611);
    });
    it('fewer answers than the list holds: all of them, and every day report of the time asked for', async () => {
      fill(5, 400); const { items } = await list(); expect([ids(items, 'f').length, ids(items, 'd').length]).toEqual([5, 400]);
    });
    it('a coach’s words on a day report past the first 300 rows are there', async () => {
      fill(300, 310); db.tables.workout_feedback_messages.push({ id: 'm', feedback_id: 'f299', sender_athlete_id: 'coach', body: 'יפה', created_at: `${DAY}T15:30:00Z` });
      const { items } = await list(); expect(items.find((i: { id: string }) => i.id === 'f299').messages).toMatchObject([{ body: 'יפה' }]);
    });
    it('an academy coach: only their own, in both reads', async () => {
      Object.assign(db.tables.athletes[0], { is_academy: true, academy_coach_id: 'ac' }); fill(310, 310); fill(3, 3, { athlete_id: 'mate' });
      user = { ...STAFF, athleteId: 'ac', role: 'academy_coach', roles: ['academy_coach'] };
      const { items } = await answer(await feedback.GET(new Request('http://x/api/workout-feedback?list=1')));
      expect([...new Set(items.map((i: { athleteId: string }) => i.athleteId)), items.length]).toEqual(['me', 610]);
    });
    it('the day reports not read: a failure, not a list without them', async () => {
      fill(300, 1); let n = 0; fails = (q) => q.table === 'workout_feedback' && q.op === 'select' && ++n === 3;
      expect((await list()).status).toBe(500);
    });
    it.each([['full, and no day report: the list in one read, and which runs were answered in another', 320, 0, 300, 2], ['day reports, and room for all: one read, as before', 200, 99, 299, 1]])('%s', async (_n, n, d, all, times) => {
      fill(n, d); db.log.length = 0; expect([(await list()).items.length, reads()]).toEqual([all, times]);
    });
  });
  it('the words can stand in a query as they are', () => { for (const w of [DID_NOT_RUN, DAY_REPORT_BACK]) expect(w).not.toMatch(/[,.:()"\\\\]/); });
  it('an academy coach who is not theirs does not see it; theirs does', async () => {
    Object.assign(db.tables.athletes[0], { is_academy: true, academy_coach_id: 'ac' }); await post();
    const seenBy = async (id: string) => { user = { ...STAFF, athleteId: id, role: 'academy_coach', roles: ['academy_coach'] }; return ((await answer(await feedback.GET(new Request('http://x/api/workout-feedback?list=1')))).items as unknown[]).length; };
    expect([await seenBy('other'), await seenBy('ac')]).toEqual([0, 1]);
  });
});
