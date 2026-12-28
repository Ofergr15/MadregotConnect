import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Every store of the week screen is one app_settings row, changed by reading it whole and writing it whole back. A read
 * that failed counted as "empty", so the save that followed erased every other week. Real routes and server code on an
 * in-memory database; synthetic people only.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let db: ReturnType<typeof createMemoryDb>;
/** What cannot be read: an app_settings key, or a table. */
let unread: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-11-24' }));
const caller = { athleteId: 'a1', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false, canApprove: true, email: 'a@x' };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }) }));
const user = { athleteId: 'a1', name: 'A', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
const publish = vi.fn(async () => ({ survey: { id: 's1' } }));
vi.mock('@/lib/surveys', () => ({ createAndSendSurvey: () => publish(), dayBeforePushSoon: async () => null, pollsOfWeek: async () => [] }));
vi.mock('@/lib/publish/server', () => ({ publishClubPost: async () => {} }));
vi.mock('@/lib/notifications/approval-server', () => ({ loadApprovals: async () => ({ mode: 'off' }), qualityOf: async () => null }));
vi.mock('@/lib/quality-session/photos-server', () => ({ readFolderLedger: async () => ({}), folderName: (d: string) => d }));

const approval = vi.hoisted(() => ({ is: {} as object }));
vi.mock('@/lib/plan-builder/message-approval', () => ({ messageApproval: async () => approval.is }));

const { OVERRIDES_KEY, OWNERS_KEY } = await import('@/lib/week-setup/model');
const { LOG_KEY } = await import('@/lib/week-setup/log');
const { PLANNED_POLLS_KEY } = await import('@/lib/week-setup/planned-polls');
const { WATCH_RESULTS_KEY } = await import('@/lib/week-setup/watch-results');
const { PLAN_DAYS_KEY } = await import('@/lib/quality-session/plan-days');
const { SPECIAL_DAYS_KEY } = await import('@/lib/quality-session/server');
const { logWeek, loadWeek } = await import('@/lib/week-setup/server');
const { sendDuePolls } = await import('@/lib/week-setup/planned-polls-server');
const week = await import('@/app/api/week-setup/route');
const override = await import('@/app/api/week-setup/override/route');
const skip = await import('@/app/api/week-setup/skip/route');
const polls = await import('@/app/api/week-setup/polls/route');
const watches = await import('@/app/api/week-setup/watches/route');
const planDays = await import('@/app/api/quality-session/plan-days/route');
const quality = await import('@/app/api/quality-session/route');

const WEEK = '2026-11-22'; const OTHER = '2026-11-29';
const req = (method: string, body?: unknown, q = '') => new Request(`http://x/api${q}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const poll = (id: string) => ({ id, question: 'q', options: ['a', 'b'], closesAt: null, multi: false, anonymous: false, audienceType: 'all', audienceId: null, sendAt: '2026-11-24T06:00:00.000Z', feed: false, by: 'A', byId: 'a1', email: '', createdAt: '2026-11-20T00:00:00Z' });
const P1 = '11111111-1111-4111-8111-111111111111'; const P2 = '22222222-2222-4222-8222-222222222222';
const STORES: Record<string, unknown> = {
  [OVERRIDES_KEY]: { [OTHER]: { 'dayBefore:2': { off: true } } },
  [LOG_KEY]: { [OTHER]: [{ at: '2026-11-23T00:00:00Z', by: 'a1', name: 'A', step: 'polls', action: 'skipped' }] },
  [PLANNED_POLLS_KEY]: { [WEEK]: [poll(P1)], [OTHER]: [{ ...poll(P2), sendAt: '2026-11-30T06:00:00.000Z' }] },
  [PLAN_DAYS_KEY]: { [OTHER]: [2, 5] },
  [SPECIAL_DAYS_KEY]: ['2026-12-01'],
};
const stored = () => Object.fromEntries(db.tables.app_settings.map((r) => [r.key, JSON.parse(r.value)]));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.useFakeTimers({ now: new Date('2026-11-24T08:00:00Z'), toFake: ['Date'] });
  publish.mockClear(); unread = null; user.isSuperUser = false;
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'],
      day_sessions: ['session_date', 'title', 'start_time', 'quality', 'nutrition'],
      program_weeks: ['week_number', 'week_start_date', 'training_pdf_url', 'nutrition_pdf_url'],
      scheduled_notifications: ['id', 'url', 'status', 'last_sent_at', 'kind', 'title_he', 'body_he', 'scheduled_at', 'next_run_at', 'audience_type', 'audience_id', 'schedule_type'],
      athletes: ['id', 'name', 'role', 'extra_roles', 'is_super_user'],
      groups: ['id', 'name', 'coach_id', 'created_at'],
    },
    unique: { app_settings: [['key']] },
    fail: (q) => (q.op === 'select' && unread && (q.table === unread || (q.table === 'app_settings' && q.filters.includes(`key=eq.${unread}`))) ? TIMEOUT : null),
  });
  for (const [key, value] of Object.entries(STORES)) db.tables.app_settings.push({ key, value: JSON.stringify(value), updated_at: 'then' });
  // Everything is the coach's as well.
  db.tables.app_settings.push({ key: OWNERS_KEY, value: JSON.stringify(Object.fromEntries(['workouts', 'nutrition', 'quality', 'notifications', 'polls', 'message'].map((s) => [s, 'both']))), updated_at: 'then' });
});

describe('a save after a read that failed writes nothing', () => {
  const nothing = async (key: string, act: () => Promise<Response>) => {
    const before = JSON.stringify(db.tables);
    unread = key;
    const res = await act();
    expect(res.status).toBe(500);
    expect(await res.json()).toHaveProperty('error');
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(publish).not.toHaveBeenCalled();
  };

  it('a change to one notification', () => nothing(OVERRIDES_KEY, () => override.PUT(req('PUT', { week: WEEK, key: 'dayBefore:2', value: { off: true } }))));
  it('the quality days', () => nothing(PLAN_DAYS_KEY, () => planDays.PUT(req('PUT', { week: WEEK, days: [3] }))));
  it('a special day', () => { user.isSuperUser = true; return nothing(SPECIAL_DAYS_KEY, () => quality.PUT(req('PUT', { date: '2026-11-26', special: true }))); });
  it('"not this week", which is only a line in the log', () => nothing(LOG_KEY, () => skip.POST(req('POST', { week: WEEK, step: 'polls' }))));
  it('a planned poll', () => nothing(PLANNED_POLLS_KEY, () => polls.POST(req('POST', { week: WEEK, poll: { ...poll(''), sendAt: '2026-11-25T06:00:00.000Z' } }))));
  it('a poll sent now: not sent either', () => nothing(PLANNED_POLLS_KEY, () => polls.POST(req('POST', { week: WEEK, now: true, poll: poll('') }))));
  it('taking a poll back', () => nothing(PLANNED_POLLS_KEY, () => polls.DELETE(req('DELETE', { week: WEEK, id: P1 }))));

  it('the tick\'s planned polls: none sent, none lost', async () => {
    const before = JSON.stringify(db.tables);
    unread = PLANNED_POLLS_KEY;
    await expect(sendDuePolls(db.client as never, new Date())).rejects.toMatchObject(TIMEOUT);
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(publish).not.toHaveBeenCalled();
  });

  it('a line in the log never fails its action, and is not written over the others', async () => {
    unread = LOG_KEY;
    expect(await logWeek(db.client as never, WEEK, null, 'workouts', 'plan_uploaded')).toBe(false);
    expect(stored()).toMatchObject(STORES);
  });
});

describe('the same saves when the read works', () => {
  it('change their own week and keep the others', async () => {
    expect((await override.PUT(req('PUT', { week: WEEK, key: 'dayBefore:2', value: { off: true } }))).status).toBe(200);
    expect((await planDays.PUT(req('PUT', { week: WEEK, days: [3] }))).status).toBe(200);
    expect((await skip.POST(req('POST', { week: WEEK, step: 'polls' }))).status).toBe(200);
    expect((await polls.DELETE(req('DELETE', { week: WEEK, id: P1 }))).status).toBe(200);
    const s = stored();
    expect(Object.keys(s[OVERRIDES_KEY]).sort()).toEqual([WEEK, OTHER]);
    expect(s[PLAN_DAYS_KEY]).toEqual({ [OTHER]: [2, 5], [WEEK]: [3] });
    expect(s[LOG_KEY][OTHER]).toHaveLength(1);
    expect(s[PLANNED_POLLS_KEY][OTHER]).toHaveLength(1);
  });
});

describe('who may change it could not be read', () => {
  it('is an error, not the default owners', async () => {
    unread = OWNERS_KEY;
    const before = JSON.stringify(db.tables);
    for (const res of [
      await override.PUT(req('PUT', { week: WEEK, key: 'dayBefore:2', value: null })),
      await skip.POST(req('POST', { week: WEEK, step: 'polls' })),
      await polls.DELETE(req('DELETE', { week: WEEK, id: P1 })),
      await watches.GET(req('GET', undefined, `?week=${WEEK}`)),
      await planDays.GET(req('GET', undefined, `?week=${WEEK}`)),
      await planDays.PUT(req('PUT', { week: WEEK, days: [3] })),
    ]) expect(res.status).toBe(500);
    expect(JSON.stringify(db.tables)).toBe(before);
  });
});

describe('the week screen', () => {
  it.each(['weekly_plans', 'program_weeks', 'day_sessions', PLAN_DAYS_KEY, LOG_KEY, PLANNED_POLLS_KEY, WATCH_RESULTS_KEY, OVERRIDES_KEY, 'reminder_config'])(
    '%s not read: an error, never "missing"', async (what) => {
      unread = what;
      await expect(loadWeek(db.client as never, WEEK)).rejects.toMatchObject(TIMEOUT);
      expect((await week.GET(req('GET', undefined, `?week=${WEEK}`))).status).toBe(500);
    });

  it.each([[{ messageApproval: 'needed' }], [{ messageApproval: 'unread' }], [{}]])('the week says that its message waits for an approval, and nothing when it does not: %j', async (is) => {
    approval.is = is;
    try {
      const r = await week.GET(req('GET', undefined, `/week-setup?week=${WEEK}`));
      const body = await r.json();
      expect([r.status, body.weekStart, body.messageApproval, 'messageApproval' in body]).toEqual([200, WEEK, (is as { messageApproval?: string }).messageApproval, 'messageApproval' in is]);
    } finally { approval.is = {}; }
  });
  it('everything read, and no plan: "none", as before', async () => {
    const res = await week.GET(req('GET', undefined, `?week=${WEEK}`));
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toEqual({ status: 'none', createdAt: null, newestStatus: 'none', delivered: false });
  });
});
