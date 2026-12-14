process.env.TZ = 'Asia/Jerusalem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

/**
 * CONTRACT for the native feed's top: GET /api/feed/top (task 340). See docs/contracts/feed-top.md.
 *
 * The real route and the real show/hide rules (lib/feed/top.ts, moved from the PWA cards) run;
 * faked are the session and the upstream route handlers it composes, each of which has its
 * own suite (feedContract, weeklyDashboardContract, …). The fixture
 * docs/contracts/fixtures/feed-top.v1.example.json is the exact body for one Saturday evening
 * with every block present; any drift fails here (UPDATE_FIXTURE=1 rewrites it).
 */

type User = { athleteId: string | null; isStaff: boolean; name: string };
let session: { ok: true; user: User } | { ok: false; status: number; error: string } = { ok: false, status: 401, error: 'Missing bearer token' };
vi.mock('@/lib/auth-session', async (orig) => {
  const real = await orig<typeof import('@/lib/auth-session')>();
  return { authError: real.authError, requireSession: async () => session };
});
let academyRow: { is_academy: boolean; group_id: string | null } | null = null;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: academyRow, error: null }) }) }) }) }),
}));

/** What each upstream handler answers, and every call it got (path + auth header). */
const answers: Record<string, () => Response> = {};
const calls: Array<{ name: string; url: string; auth: string | null }> = [];
const upstream = (name: string) => ({
  GET: async (r?: Request) => {
    calls.push({ name, url: r ? r.url : '', auth: r ? r.headers.get('authorization') : null });
    return answers[name] ? answers[name]() : new Response('{}', { status: 500 });
  },
});
vi.mock('@/app/api/dashboard/weekly/route', () => upstream('weekly'));
vi.mock('@/app/api/my-watch/route', () => upstream('my-watch'));
vi.mock('@/app/api/feed/highlight/route', () => upstream('highlight'));
vi.mock('@/app/api/week-story/route', () => upstream('week-story'));
vi.mock('@/app/api/feed/celebrations/route', () => upstream('celebrations'));
vi.mock('@/app/api/activities/route', () => upstream('activities'));
vi.mock('@/app/api/reminder-config/route', () => upstream('reminder-config'));
vi.mock('@/app/api/stories/weekly/route', () => upstream('stories-weekly'));
vi.mock('@/app/api/wellness/route', () => upstream('wellness'));

const top = await import('@/app/api/feed/top/route');

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Saturday 28.11.2026, 19:00 Israel: the last-week window is open, the plan week is still 22.11.
const SAT_EVENING = '2026-11-28T17:00:00Z';
const SESSION = (over: Record<string, unknown> = {}) => ({
  key: 'w-sat', dayOfWeek: 6, name: 'ארוך', type: 'long', kind: null, partIndex: 0, partCount: 1, optional: false,
  kmMin: 18, kmMax: 20, kmFrom: 'distance', durationSec: 6600, steps: [], ...over,
});
const WEEKLY = { currentWeekStart: '2026-11-22', hasPlan: true, hasClubPlan: true, sessions: [SESSION({ key: 'w-tue', dayOfWeek: 2, name: 'אינטרוולים', type: 'interval', kmMin: 10, kmMax: 12 }), SESSION()] };
const RUN = (id: string, start: string, km: number, sec: number) => ({
  id, athlete_id: ME, activity_type: 'running', start_time: start, distance: km * 1000, duration: sec, moving_duration: sec,
  elevation_gain: 20, calories: 500,
});
const RUNS = [
  RUN('r-prev', '2026-11-19T06:00:00+00:00', 12, 3600),
  RUN('r-tue', '2026-11-24T18:30:00+00:00', 11, 3200),
  RUN('r-thu', '2026-11-26T06:00:00+00:00', 8, 2600),
];
const WATCH_MISSING = {
  garminConnected: false, weekStartDate: '2026-11-22', hasPlan: true, onWatch: ['2026-11-24'],
  days: { '2026-11-24': { sentAt: '2026-11-21T18:00:00Z', ran: true, replaced: false } }, provider: 'garmin',
  missing: { expected: ['2026-11-24', '2026-11-28'], missing: ['2026-11-28'], reason: 'disconnected', fixable: true },
};
const HIGHLIGHT = { highlight: { week: { weekStart: '2026-11-22', km: 19, targetMin: 30, targetMax: 32, dailyKm: [0, 0, 11, 0, 8, 0, 0], daysElapsed: 7 }, challenge: null } };
const CELEBRATIONS = {
  today: '2026-11-28',
  entries: [{ item: { id: 'fi-bday', type: 'announcement', body: 'מזל טוב @[חבר](22222222-2222-4222-8222-222222222222)' }, celebration: { kind: 'birthday', honorees: [MATE] }, honorees: [{ id: MATE, name: 'חבר', avatarUrl: null }] }],
  club: [],
};

function allAnswers() {
  answers.weekly = json(WEEKLY);
  answers['my-watch'] = json(WATCH_MISSING);
  answers.highlight = json(HIGHLIGHT);
  answers['week-story'] = json({ story: { weekEnd: '2026-11-28' } });
  answers.celebrations = json(CELEBRATIONS);
  answers.activities = json({ activities: RUNS });
  answers['reminder-config'] = json({ config: { teamDays: [2, 5], workoutHour: 18 } });
  answers['stories-weekly'] = json({ allowed: true, tester: false, preview: false, state: 'all', viewingAs: false });
  answers.wellness = json({ nights: [{ date: '2026-11-25', sleep_seconds: 25200, resting_hr: 48 }] });
}

const member = (over: Partial<User> = {}): typeof session => ({ ok: true, user: { athleteId: ME, isStaff: false, name: 'אני', ...over } });
const get = (headers: Record<string, string> = { authorization: 'Bearer t' }) =>
  top.GET(new Request('http://x/api/feed/top', { headers }));
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(SAT_EVENING);
  for (const k of Object.keys(answers)) delete answers[k];
  calls.length = 0;
  academyRow = { is_academy: false, group_id: 'g1' };
  session = member();
  allAnswers();
});
afterEach(() => { vi.useRealTimers(); });

describe('GET /api/feed/top — auth', () => {
  it('no session → 401 { error } and no upstream call', async () => {
    session = { ok: false, status: 401, error: 'Missing bearer token' };
    const res = await get({});
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'Missing bearer token' });
    expect(calls).toEqual([]);
  });

  it('every upstream gets the caller\'s own bearer token; activities are self-scoped to the session athlete', async () => {
    await get({ authorization: 'Bearer mine' });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls.filter((x) => x.name !== 'reminder-config')) expect(c.auth, c.name).toBe('Bearer mine');
    const acts = calls.filter((c) => c.name === 'activities');
    expect(acts).toHaveLength(1);
    const q = new URL(acts[0].url).searchParams;
    expect(q.get('athleteId')).toBe(ME);
    expect(q.get('scope')).toBe('self');
  });
});

describe('GET /api/feed/top — body', () => {
  it('matches the fixture (Saturday evening, every block present)', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(
      ['celebrations', 'generatedAt', 'goalRace', 'highlight', 'lastWeek', 'nextSession', 'today', 'weekRecap', 'weekWatch'],
    );
    const FILE = join(process.cwd(), 'docs/contracts/fixtures/feed-top.v1.example.json');
    const text = JSON.stringify({ _note: 'Synthetic. Exact GET /api/feed/top body on Saturday 2026-11-28 19:00 Israel (feedTopContract.test.ts).', ...body }, null, 2) + '\n';
    if (process.env.UPDATE_FIXTURE === '1' || !existsSync(FILE)) writeFileSync(FILE, text);
    expect(readFileSync(FILE, 'utf8')).toBe(text);
  });

  it('each block says what it claims', async () => {
    const body = await (await get()).json();
    expect(body.today).toBe('2026-11-28');
    expect(body.goalRace).toEqual({ nameKey: 'valenciaMarathon', date: '2026-12-06', days: 7, week: 16, totalWeeks: 17 });
    expect(body.nextSession.next).toMatchObject({ date: '2026-11-28', isToday: true, index: 1, total: 1, asksRsvp: false, lineupWeekStart: '2026-11-22' });
    expect(body.nextSession.next.session.key).toBe('w-sat');
    expect(body.nextSession.doneToday).toBeNull();
    expect(body.weekWatch).toMatchObject({ status: 'missing', missing: ['2026-11-28'], reason: 'disconnected', fixable: true, latestSentAt: null });
    expect(body.highlight).toEqual(HIGHLIGHT.highlight);
    expect(body.weekRecap).toBe(true);
    expect(body.lastWeek).toMatchObject({ anchor: '2026-11-28', dismissKey: 'mc:weekSummaryDismissed:2026-11-28', access: { tester: false, preview: false } });
    expect(body.lastWeek.report).toMatchObject({ from: '2026-11-22', to: '2026-11-28', runs: 2, km: 19, restingHr: 48 });
    expect(body.lastWeek.previous).toMatchObject({ to: '2026-11-21', runs: 1, km: 12 });
    expect(body.celebrations).toEqual(CELEBRATIONS);
  });
});

describe('GET /api/feed/top — the PWA cards\' show/hide rules', () => {
  it('today\'s session run → doneToday, and with nothing left this week next is null', async () => {
    answers.activities = json({ activities: [...RUNS, RUN('r-sat', '2026-11-28T07:00:00+00:00', 19, 6000)] });
    const { nextSession } = await (await get()).json();
    expect(nextSession.next).toBeNull();
    expect(nextSession.doneToday).toMatchObject({ km: 19, sec: 6000, runId: 'r-sat' });
    expect(nextSession.doneToday.session.key).toBe('w-sat');
  });

  it('a team day asks for RSVP', async () => {
    at('2026-11-24T05:00:00Z'); // Tuesday 07:00, nothing run yet
    answers.activities = json({ activities: [] });
    const { nextSession } = await (await get()).json();
    expect(nextSession.next).toMatchObject({ date: '2026-11-24', asksRsvp: true });
  });

  it('no plan this week → nextSession null', async () => {
    answers.weekly = json({ ...WEEKLY, hasPlan: false, sessions: [] });
    expect((await (await get()).json()).nextSession).toBeNull();
  });

  it('academy-only trainee → no club-plan cards (nextSession, weekWatch)', async () => {
    academyRow = { is_academy: true, group_id: null };
    const body = await (await get()).json();
    expect(body.nextSession).toBeNull();
    expect(body.weekWatch).toBeNull();
    expect(body.highlight).not.toBeNull();
  });

  it('week watch: Apple → null; all sent within 36h → allSent; older → null', async () => {
    answers['my-watch'] = json({ ...WATCH_MISSING, provider: 'apple' });
    expect((await (await get()).json()).weekWatch).toBeNull();

    const allSent = { ...WATCH_MISSING, missing: { ...WATCH_MISSING.missing, missing: [] }, days: { '2026-11-28': { sentAt: '2026-11-28T08:00:00Z', ran: false } } };
    answers['my-watch'] = json(allSent);
    expect((await (await get()).json()).weekWatch).toMatchObject({ status: 'allSent', latestSentAt: '2026-11-28T08:00:00Z' });

    answers['my-watch'] = json({ ...allSent, days: { '2026-11-26': { sentAt: '2026-11-26T08:00:00Z', ran: false } } });
    expect((await (await get()).json()).weekWatch).toBeNull();
  });

  it('outside Saturday 18:00 → Sunday 10:00: no lastWeek, and neither the story gate nor wellness is asked', async () => {
    at('2026-11-25T09:00:00Z');
    const body = await (await get()).json();
    expect(body.lastWeek).toBeNull();
    expect(calls.map((c) => c.name)).not.toContain('stories-weekly');
    expect(calls.map((c) => c.name)).not.toContain('wellness');
  });

  it('story gate closed (404) → no lastWeek', async () => {
    answers['stories-weekly'] = json({ allowed: false }, 404);
    expect((await (await get()).json()).lastWeek).toBeNull();
  });

  it('a week with no runs → no lastWeek', async () => {
    answers.activities = json({ activities: [] });
    expect((await (await get()).json()).lastWeek).toBeNull();
  });

  it('after race day → goalRace null', async () => {
    at('2026-12-08T10:00:00Z');
    expect((await (await get()).json()).goalRace).toBeNull();
  });

  it('a failing source nulls only its own block', async () => {
    answers.celebrations = json({ error: 'Failed to load' }, 500);
    answers.highlight = () => { throw new Error('boom'); };
    const body = await (await get()).json();
    expect(body.celebrations).toBeNull();
    expect(body.highlight).toBeNull();
    expect(body.nextSession).not.toBeNull();
    expect(body.weekWatch).not.toBeNull();
  });

  it('staff account with no athlete row → club blocks only, no personal reads', async () => {
    session = member({ athleteId: null, isStaff: true });
    answers.highlight = json({ highlight: null });
    answers['week-story'] = json({ story: null });
    const body = await (await get()).json();
    expect(body).toMatchObject({ nextSession: null, weekWatch: null, highlight: null, weekRecap: false, lastWeek: null });
    expect(body.goalRace).not.toBeNull();
    expect(body.celebrations).toEqual(CELEBRATIONS);
    expect(calls.map((c) => c.name).sort()).toEqual(['celebrations', 'highlight', 'week-story']);
  });
});
