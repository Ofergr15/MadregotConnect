import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';
import { buildSuggestions } from '@/lib/academy/suggestions';

/** Item 150: "being handled", on the alert of days without a run (`no_run_alert_handled`, off by default). */

const id = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const [BOSS, COACH, A, B, C, YOUNG] = [1, 2, 3, 4, 5, 6].map(id);
const NOW = new Date('2026-12-16T10:00:00Z');
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const boss = { athleteId: BOSS, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false } as Record<string, unknown>;
const coach = { athleteId: COACH, role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } as Record<string, unknown>;

let db: ReturnType<typeof createMemoryDb>;
let caller = boss;
let on: string[] = [];
let switchDown = false;
let down: (q: { table: string; op: string; columns?: string | null; filters: string[] }) => boolean = () => false;
let scope: Set<string> | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireStaffCaller: async () => (caller.isStaff ? { denied: null, caller } : { denied: Response.json({ error: 'x', code: 'staff_required' }, { status: 403 }), caller }),
}));
vi.mock('@/lib/features/server', async (o) => ({
  ...(await o<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (f: string) => f === 'coach_alerts' || on.includes(f),
  featureKnown: async (f: string) => (switchDown ? null : on.includes(f)),
}));
let scopeDown = false;
vi.mock('@/lib/academy/staff-scope', async (o) => ({ ...(await o<object>()), staffAthleteScope: async () => { if (scopeDown) throw { code: '57014' }; return scope; } }));
vi.mock('next/cache', async (o) => ({ ...(await o<object>()), unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ packCapacity: 20 }) }));
vi.mock('@/lib/academy/report', async (o) => ({ ...(await o<typeof import('@/lib/academy/report')>()), computeAcademyWeekAdherence: async () => ({ athletes: [] }) }));
vi.mock('@/lib/feedback/pain-server', async (o) => ({
  ...(await o<object>()),
  painEyes: async (_db: unknown, c: { role: string }) => () => c.role === 'admin',
}));

const alertsRoute = await import('@/app/api/coach/alerts/route');
const { POST, DELETE } = await import('@/app/api/coach/alerts/handled/route');
const quietRoute = await import('@/app/api/coach/quiet/route');
const members = await import('@/app/api/academy/members/route');
const { FEATURES } = await import('@/lib/features/flags');

type Row = Record<string, unknown>;
type Alerts = { runners: Array<{ id: string; alerts: Array<{ kind: string }> }>; counts: { noRun: number }; noRunHandled?: Row[]; noRunAway?: Row[] } & Row;
const alertsText = async () => { const r = await alertsRoute.GET(new Request('http://x/api/coach/alerts?days=3')); expect(r.status).toBe(200); return r.text(); };
const alerts = async () => JSON.parse(await alertsText()) as Alerts;
const noRun = (a: Alerts) => a.runners.filter((r) => r.alerts.some((x) => x.kind === 'noRun')).map((r) => r.id).filter((x) => x !== BOSS && x !== COACH).sort();
const membersText = async () => { const r = await members.GET(new Request('http://x/api/academy/members?weekStart=2026-12-13')); expect(r.status).toBe(200); return r.text(); };
const member = async (who: string) => (JSON.parse(await membersText()) as { members: Array<Row & { attention: string[] }> }).members.find((m) => m.athleteId === who)!;
const quietText = async (q = '') => { const r = await quietRoute.GET(new Request(`http://x/api/coach/quiet?days=3${q}`)); expect(r.status).toBe(200); return r.text(); };
type Quiet = { quiet: Array<Row & { id: string }>; noRunAway?: Row[] } & Row;
const quietList = async (q = '') => JSON.parse(await quietText(q)) as Quiet;
const URL_ = 'http://x/api/coach/alerts/handled';
const answer = async (r: Response) => ({ status: r.status, body: (await r.json()) as Row & { handled: Row & { at: string } } });
const post = async (body: unknown) => answer(await POST(new Request(URL_, { method: 'POST', body: JSON.stringify(body) })));
const undo = async (athleteId: string, at: string) => answer(await DELETE(new Request(`${URL_}?${new URLSearchParams({ athleteId, at })}`, { method: 'DELETE' })));
const run = (athlete_id: string, day: string) => db.tables.athlete_activities.push({ id: `${athlete_id}-${day}`, athlete_id, distance: 10_000, duration: 3000, start_time: `${day}T06:00:00Z`, activity_type: 'running', source: 'garmin' });
const person = (who: string, name: string, over: Row = {}) => db.tables.athletes.push({
  id: who, name, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', role: 'runner', garmin_auth: 'enc:x', has_garmin: true, availability: 'active',
  created_at: '2026-01-01T00:00:00Z', approved_at: '2026-01-01T00:00:00Z', academy_joined_on: '2026-01-01', birth_date: '1980-01-01', is_youth: false, ...over,
});
const stored = () => db.tables.app_settings.map((r) => r.key);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  caller = boss; on = ['no_run_alert_handled']; switchDown = false; down = () => false; scope = null; scopeDown = false;
  clearYouthCache();
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      groups: ['id', 'name', 'coach_id'],
      athletes: ['id', 'name', 'email', 'avatar_url', 'status', 'role', 'approved', 'approved_at', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'is_academy', 'created_at',
        'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'last_seen_at', 'extra_roles', 'coach_id', 'groups', 'academy_track', 'is_youth', 'birth_date',
        'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'start_time', 'activity_type', 'source'],
      benchmark_results: ['id', 'coach_id', 'status'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
      academy_tests: ['athlete_id', 'status'],
      activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
      workout_deliveries: ['id', 'athlete_id', 'workout_date', 'status', 'workout_key'],
      athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr'],
    },
    unique: { app_settings: [['key']] },
    fail: (q) => (down(q as never) ? { code: '57014', message: 'timeout' } : null),
  });
  person(BOSS, 'Boss', { role: 'admin', is_academy: false }); person(COACH, 'Coach', { role: 'coach', is_academy: false });
  person(A, 'Runner A'); person(B, 'Runner B', { is_academy: false }); // one of each track
  for (const p of [BOSS, COACH]) run(p, '2026-12-16');
  run(A, '2026-12-01'); run(B, '2026-12-08');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('off, as shipped', () => {
  it('is off by default', () => { expect(FEATURES.no_run_alert_handled.defaultEnabled).toBe(false); });

  it('both answers are the same bytes with a mark and somebody out as without the feature, and no mark is read', async () => {
    on = [];
    person(C, 'Runner C', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' });
    const read = async () => [await alertsText(), await membersText(), await quietText(), await quietText('&week=plan')];
    const before = await read();
    db.tables.app_settings.push({ key: `norunhandled:${A}`, value: JSON.stringify({ v: 1, run: '2026-12-01', by: BOSS, at: NOW.toISOString() }) });
    db.log.length = 0;
    expect(await read()).toEqual(before);
    expect(JSON.stringify(db.log)).not.toContain('norunhandled');
    expect(before.join()).not.toMatch(/noRunHandled|noRunAway|noRunAlertOff|mayHandleNoRun/);
    expect(noRun(JSON.parse(before[0]))).toEqual([A, B]);
  });

  it('marking and undoing are not there; a switch that was not read is 503, and every alert is shown', async () => {
    on = [];
    expect(await post({ athleteId: A, lastRun: '2026-12-01' })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect((await undo(A, NOW.toISOString())).status).toBe(404);
    switchDown = true;
    expect((await post({ athleteId: A, lastRun: '2026-12-01' })).status).toBe(503);
    expect(noRun(await alerts())).toEqual([A, B]);
    expect(stored()).toEqual([]);
  });
});

describe('marked', () => {
  it('goes away for all the staff, with who and when; the others stay', async () => {
    expect(noRun(await alerts())).toEqual([A, B]);
    const r = await post({ athleteId: A, lastRun: '2026-12-01' });
    const handled = { at: NOW.toISOString(), until: days(14).toISOString(), by: { id: BOSS, name: 'Boss' }, mine: true };
    expect(r).toEqual({ status: 200, body: { athleteId: A, handled } });
    caller = coach;
    const a = await alerts();
    expect(noRun(a)).toEqual([B]);
    expect(a.counts.noRun).toBe(1);
    expect(a.mayHandleNoRun).toBe(true);
    expect(a.noRunHandled).toEqual([{ id: A, name: 'Runner A', lastRun: '2026-12-01', daysSince: 15, handled: { ...handled, mine: false } }]);
    expect(a).not.toHaveProperty('noRunHandledUnread');
  });

  it('both tracks: a club runner too, and the academy list', async () => {
    await post({ athleteId: B, lastRun: '2026-12-08' });
    expect(noRun(await alerts())).toEqual([A]);
    caller = boss;
    expect((await member(A)).attention).toContain('inactive');
    await post({ athleteId: A, lastRun: '2026-12-01' });
    const m = await member(A);
    expect(m.attention).not.toContain('inactive');
    expect(m.attention).not.toContain('no_runs');
    expect(m).toMatchObject({ noRunAlertOff: true, daysSinceActivity: 15, noRunHandled: { by: { name: 'Boss' }, mine: true } });
  });

  it('a run ends it, and the next gap is a new alert that can be marked again', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    run(A, '2026-12-17');
    vi.setSystemTime(days(1));
    expect((await alerts()).noRunHandled).toEqual([]);
    vi.setSystemTime(days(5));
    expect(noRun(await alerts())).toContain(A);
    expect(await member(A)).not.toHaveProperty('noRunAlertOff');
    caller = coach;
    expect(await post({ athleteId: A, lastRun: '2026-12-17' })).toMatchObject({ status: 200, body: { handled: { at: days(5).toISOString(), mine: true } } });
    expect(noRun(await alerts())).not.toContain(A);
    expect(stored()).toHaveLength(1);
  });

  it('comes back by itself after 14 days', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    vi.setSystemTime(new Date(days(14).getTime() - 1000));
    expect(noRun(await alerts())).toEqual([B]);
    vi.setSystemTime(days(14));
    expect(noRun(await alerts())).toEqual([A, B]);
    expect((await post({ athleteId: A, lastRun: '2026-12-01' })).status).toBe(200);
    expect(noRun(await alerts())).toEqual([B]);
  });

  it('somebody who never ran can be marked too', async () => {
    person(C, 'Runner C');
    expect(noRun(await alerts())).toContain(C);
    expect((await post({ athleteId: C, lastRun: null })).status).toBe(200);
    expect(noRun(await alerts())).not.toContain(C);
  });

  it('a screen from before a new run does not mark', async () => {
    run(A, '2026-12-12');
    expect(await post({ athleteId: A, lastRun: '2026-12-01' })).toMatchObject({ status: 409, body: { code: 'ran_since', lastRun: '2026-12-12' } });
    expect(stored()).toEqual([]);
  });
});

describe('two coaches', () => {
  it('the second is told who was first; the same one again gets the same answer', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    vi.setSystemTime(days(1));
    expect(await post({ athleteId: A, lastRun: '2026-12-01' })).toMatchObject({ status: 200, body: { handled: { at: NOW.toISOString(), mine: true } } });
    caller = coach;
    expect(await post({ athleteId: A, lastRun: '2026-12-01' })).toMatchObject({ status: 409, body: { code: 'already_handled', athleteId: A, handled: { by: { name: 'Boss' }, mine: false } } });
  });

  it('at the same moment, new and over an old one: one is kept, and only one is told it is theirs', async () => {
    const { mark } = await import('@/lib/coach/no-run-handled');
    for (const at of [NOW, days(20)]) {
      const r = await Promise.all([BOSS, COACH].map((by) => mark(db.client as never, A, by, '2026-12-01', at)));
      expect(r.map((x) => x.is).sort()).toEqual(['marked', 'taken']);
      expect(r[0].mark).toEqual(r[1].mark);
      expect(stored()).toHaveLength(1);
    }
  });
});

describe('undo', () => {
  it('by a colleague as well; again is the same; the alert is back', async () => {
    const { body } = await post({ athleteId: A, lastRun: '2026-12-01' });
    caller = coach;
    for (let i = 0; i < 2; i++) expect(await undo(A, body.handled.at)).toEqual({ status: 200, body: { athleteId: A, handled: null } });
    expect(noRun(await alerts())).toEqual([A, B]);
  });
  it('one that was marked again since is not undone', async () => {
    const { body } = await post({ athleteId: A, lastRun: '2026-12-01' });
    await undo(A, body.handled.at);
    vi.setSystemTime(days(1));
    await post({ athleteId: A, lastRun: '2026-12-01' });
    expect(await undo(A, body.handled.at)).toMatchObject({ status: 409, body: { code: 'changed', handled: { at: days(1).toISOString() } } });
    expect(stored()).toHaveLength(1);
  });
});

describe('who may', () => {
  it('not a runner, not while viewing as somebody, not outside the scope, not with a bad body', async () => {
    const no = async (status: number, code: string) => {
      expect(await post({ athleteId: A, lastRun: '2026-12-01' })).toMatchObject({ status, body: { code } });
      expect(await undo(A, NOW.toISOString())).toMatchObject({ status, body: { code } });
    };
    caller = { ...coach, isStaff: false }; await no(403, 'staff_required');
    caller = { ...coach, viewingAsBy: BOSS }; await no(403, 'view_as');
    caller = coach; scope = new Set([B]); await no(403, 'not_your_trainee');
    scope = null;
    for (const b of [null, {}, { athleteId: A }, { athleteId: A, lastRun: 'x' }, { lastRun: null }]) expect((await post(b)).status).toBe(400);
    expect((await undo(A, 'x')).status).toBe(400);
    expect(stored()).toEqual([]);
  });
  it('the lists hold only the people of the scope', async () => {
    person(C, 'Runner C', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' });
    on.push('injury_staff_only');
    await post({ athleteId: A, lastRun: '2026-12-01' });
    scope = new Set([B]);
    const a = await alerts();
    expect([a.noRunHandled, a.noRunAway]).toEqual([[], []]);
    expect(JSON.stringify(a)).not.toContain(A);
  });
});

describe('a failed read', () => {
  it('of the marks: every alert is shown, and it is said', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    down = (q) => q.table === 'app_settings';
    const a = await alerts();
    expect(noRun(a)).toEqual([A, B]);
    expect(a).toMatchObject({ noRunHandledUnread: true, noRunHandled: [], counts: { noRun: 2 } });
    expect((await member(A)).attention).toContain('inactive');
    expect(await member(A)).not.toHaveProperty('noRunAlertOff');
    for (const r of [await post({ athleteId: B, lastRun: '2026-12-08' }), await undo(A, NOW.toISOString())]) expect(r.status).toBe(503);
    down = () => false;
    expect(stored()).toEqual([`norunhandled:${A}`]);
  });
  it('of the runs, or a write that failed: 503 and nothing is kept', async () => {
    down = (q) => q.table === 'athlete_activities';
    expect((await post({ athleteId: A, lastRun: '2026-12-01' })).status).toBe(503);
    down = (q) => q.table === 'app_settings' && q.op !== 'select';
    expect((await post({ athleteId: A, lastRun: '2026-12-01' })).status).toBe(503);
    expect(stored()).toEqual([]);
  });
  it('of the name: still handled, with no name', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    db.tables.athletes.find((p) => p.id === BOSS)!.name = null;
    expect((await alerts()).noRunHandled).toMatchObject([{ id: A, handled: { by: null, mine: true } }]);
  });
  it('of who is out: said, and nobody is named', async () => {
    person(C, 'Runner C', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' });
    on.push('injury_staff_only');
    down = (q) => q.table === 'athletes' && String(q.columns).includes('birth_date') && !String(q.columns).includes('name');
    const a = await alerts();
    expect(a).toMatchObject({ noRunAwayUnread: true, noRunAway: [] });
    expect(JSON.stringify(a)).not.toContain(C);
  });
});

describe('injured, or on a break', () => {
  beforeEach(() => {
    person(C, 'Runner C', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' });
    person(YOUNG, 'Runner Y', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z', birth_date: '2010-01-01' });
  });

  it('listed apart for whoever may see it, and never of somebody under 21', async () => {
    on.push('injury_staff_only');
    const a = await alerts();
    expect(noRun(a)).toEqual([A, B]);
    expect(a.noRunAway).toEqual([{ id: C, name: 'Runner C', lastRun: null, daysSince: null, availability: 'injured' }]);
    expect(JSON.stringify(a)).not.toContain(YOUNG);
  });

  it('whoever may not see it gets no alert, no name and no reason', async () => {
    on.push('injury_staff_only');
    caller = coach;
    const a = await alerts();
    expect(a.noRunAway).toEqual([]);
    expect(JSON.stringify(a)).not.toMatch(new RegExp(`${C}|${YOUNG}|injured|Unread`));
    on = ['no_run_alert_handled']; caller = boss; // the switch of injuries off: nobody is told
    expect((await alerts()).noRunAway).toEqual([]);
  });

  it('the academy list: whoever is told that they are out gets no alert and no suggestion to write', async () => {
    on.push('injury_staff_only');
    const m = await member(C);
    expect(m).toMatchObject({ availability: 'injured', noRunAlertOff: true });
    expect(m.attention).not.toContain('inactive');
    expect(m).not.toHaveProperty('noRunHandled');
  });

  it('the academy list: whoever is not told gets the same bytes as with the switch off, and can still mark by hand', async () => {
    const told = await membersText(); // injury_staff_only is off for them
    on = [];
    expect(told).toBe(await membersText());
    expect(told).toContain('inactive');
    on = ['no_run_alert_handled'];
    expect((await post({ athleteId: C, lastRun: null })).status).toBe(200);
    expect(await member(C)).toMatchObject({ noRunAlertOff: true, noRunHandled: { mine: true } });
    expect(await member(C)).not.toHaveProperty('availability');
  });

  it('nothing written is about health, and nothing is said in the log', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    expect(Object.keys(JSON.parse(String(db.tables.app_settings[0].value)))).toEqual(['v', 'run', 'by', 'at']);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('the packs screen (GET /api/coach/quiet)', () => {
  const row = (q: Quiet, who: string) => q.quiet.find((r) => r.id === who);
  it('whoever is handled stays on the list, with who and when; undone or after a run it is as before', async () => {
    const before = await quietList();
    const { body } = await post({ athleteId: A, lastRun: '2026-12-01' });
    for (const q of [await quietList(), await quietList('&week=plan')]) {
      expect(q.quiet.map((r) => r.id)).toEqual(before.quiet.map((r) => r.id));
      expect(row(q, A)).toMatchObject({ mayHandleNoRun: true, noRunHandled: { at: NOW.toISOString(), by: { id: BOSS, name: 'Boss' }, mine: true } });
      expect(row(q, B)).toMatchObject({ mayHandleNoRun: true });
      expect(row(q, B)).not.toHaveProperty('noRunHandled');
      expect(q).not.toHaveProperty('away');
    }
    await undo(A, body.handled.at);
    expect(await quietList()).toEqual(before);
  });
  it('outside the scope: the row as before, without who handles it', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    person(C, 'Runner C', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' });
    on.push('injury_staff_only'); scope = new Set([B]);
    const q = await quietList();
    expect(row(q, A)).toEqual({ id: A, name: 'Runner A', squad: null, lastRun: '2026-12-01', daysSince: 15 });
    expect(row(q, B)).toMatchObject({ mayHandleNoRun: true });
    expect(q.noRunAway).toEqual([]);
  });
  it('who is out: apart, by the rule of the management home, never under 21', async () => {
    person(C, 'Runner C', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' });
    person(YOUNG, 'Runner Y', { availability: 'injured', availability_since: '2026-12-01T00:00:00Z', birth_date: '2010-01-01' });
    on.push('injury_staff_only');
    const q = await quietText();
    expect((JSON.parse(q) as Quiet).noRunAway).toEqual((await alerts()).noRunAway);
    expect((JSON.parse(q) as Quiet).noRunAway).toMatchObject([{ id: C, availability: 'injured' }]);
    expect(q).not.toContain(YOUNG);
    caller = coach;
    expect(await quietText()).not.toMatch(new RegExp(`${C}|${YOUNG}|injured|Unread`));
  });
  it('the marks or the scope not read: the whole list, no buttons, and it is said', async () => {
    await post({ athleteId: A, lastRun: '2026-12-01' });
    const whole = (await quietList()).quiet.map((r) => r.id);
    const check = async () => {
      const q = await quietList();
      expect(q.quiet.map((r) => r.id)).toEqual(whole);
      expect(q.noRunHandledUnread).toBe(true);
      expect(JSON.stringify(q.quiet)).not.toMatch(/noRunHandled|mayHandle/);
    };
    down = (q) => q.table === 'app_settings'; await check();
    down = () => false; scopeDown = true; await check();
  });
});

it('the web suggestion to write skips whoever has no alert', () => {
  const m = (athleteId: string, more = {}) => ({ athleteId, name: athleteId, approved: true, status: 'active', academyCoachId: null, academyJoinedOn: null, daysSinceActivity: 9, ...more });
  const of = (list: unknown[]) => JSON.stringify(buildSuggestions({ members: list, today: '2026-12-16' } as never));
  expect(of([m('q1')])).toContain('q1');
  expect(of([m('q1', { noRunAlertOff: true })])).not.toContain('"q1"');
});
