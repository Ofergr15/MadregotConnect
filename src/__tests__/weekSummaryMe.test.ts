// T94b — the weekly summary's rules (lib/week-summary/model.ts) and its three routes against an
// in-memory DB. FIXTURE data only; nothing leaves the test.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import {
  buildMeSummary, dueWindow, effectiveSettings, parseSettingsBody, sendWeekday, windowContaining, windowFrom,
  DEFAULT_SETTINGS, pushCopy, type SummaryActivity,
} from '@/lib/week-summary/model';

describe('week range and send day', () => {
  it('Sunday–Saturday sends on Saturday, Monday–Sunday on Sunday', () => {
    expect(sendWeekday('sunSat')).toBe(6);
    expect(sendWeekday('monSun')).toBe(0);
  });
  it('finds the week containing a day for each range', () => {
    // 2026-12-10 is a Thursday.
    expect(windowContaining('sunSat', '2026-12-10')).toEqual({ range: 'sunSat', weekStart: '2026-12-06', weekEnd: '2026-12-12' });
    expect(windowContaining('monSun', '2026-12-10')).toEqual({ range: 'monSun', weekStart: '2026-12-07', weekEnd: '2026-12-13' });
    // A Sunday is the first day of sunSat and the last of monSun.
    expect(windowContaining('sunSat', '2026-12-13').weekStart).toBe('2026-12-13');
    expect(windowContaining('monSun', '2026-12-13').weekEnd).toBe('2026-12-13');
  });
  it('a weekStart off the range\'s first weekday is refused', () => {
    expect(windowFrom('sunSat', '2026-12-07')).toBeNull();
    expect(windowFrom('monSun', '2026-12-07')).toEqual({ range: 'monSun', weekStart: '2026-12-07', weekEnd: '2026-12-13' });
  });
  it('due from the runner\'s time to the end of the send day, never on another day', () => {
    const s = effectiveSettings(null, null);           // sunSat, 10:00
    expect(dueWindow(s, '2026-12-12', 9 * 60 + 59)).toBeNull();
    expect(dueWindow(s, '2026-12-12', 10 * 60)).toEqual({ range: 'sunSat', weekStart: '2026-12-06', weekEnd: '2026-12-12' });
    expect(dueWindow(s, '2026-12-12', 23 * 60)).not.toBeNull();
    expect(dueWindow(s, '2026-12-13', 12 * 60)).toBeNull();
    const mon = effectiveSettings(null, { range: 'monSun', notifyAt: '19:30' });
    expect(dueWindow(mon, '2026-12-13', 19 * 60 + 29)).toBeNull();
    expect(dueWindow(mon, '2026-12-13', 19 * 60 + 30)?.weekStart).toBe('2026-12-07');
    expect(dueWindow({ ...mon, notify: false }, '2026-12-13', 20 * 60)).toBeNull();
  });
});

describe('club default and the runner\'s own', () => {
  it('built-in default: list card, dark image, Sun–Sat, Saturday 10:00, health off in the image', () => {
    const s = effectiveSettings(null, null);
    expect(s).toEqual(DEFAULT_SETTINGS);
    expect(s.shareRows.sleep).toBe(false);
    expect(s.shareRows.restingHR).toBe(false);
  });
  it('the runner beats the club, field by field and row by row', () => {
    const club = { cardStyle: 'tiles' as const, range: 'monSun' as const, notifyAt: '08:00', rows: { calories: true } };
    const mine = { range: 'sunSat' as const, rows: { sleep: false } };
    const s = effectiveSettings(club, mine);
    expect(s.cardStyle).toBe('tiles');
    expect(s.range).toBe('sunSat');
    expect(s.notifyAt).toBe('08:00');
    expect(s.rows).toEqual({ ...DEFAULT_SETTINGS.rows, calories: true, sleep: false });
  });
  it('validates a body: a named field must be valid', () => {
    expect(parseSettingsBody({ range: 'satFri' })).toMatchObject({ ok: false });
    expect(parseSettingsBody({ notifyAt: '25:00' })).toMatchObject({ ok: false });
    expect(parseSettingsBody({ rows: { steps: true } })).toMatchObject({ ok: false });
    expect(parseSettingsBody({})).toMatchObject({ ok: false });
    expect(parseSettingsBody({ cardStyle: 'rows', shareRows: { sleep: true } })).toEqual({ ok: true, value: { cardStyle: 'rows', shareRows: { sleep: true } } });
  });
});

const W = windowContaining('sunSat', '2026-12-12');
const run = (day: string, km: number, source = 'garmin', calories: number | null = 500): SummaryActivity => ({ day, meters: km * 1000, seconds: km * 300, calories, source });

describe('buildMeSummary', () => {
  it('Garmin week: runs, km, time, calories, sleep and resting HR, and last week', () => {
    const s = buildMeSummary(W, [run('2026-12-01', 10), run('2026-12-06', 10), run('2026-12-08', 12.5), run('2026-12-12', 20, 'garmin', null)], [
      { date: '2026-12-06', sleep_seconds: 7 * 3600, resting_hr: 44 },
      { date: '2026-12-07', sleep_seconds: 8 * 3600, resting_hr: 46 },
      { date: '2026-11-30', sleep_seconds: null, resting_hr: 50 },
    ])!;
    expect(s.runs).toBe(3);
    expect(s.km).toBe(42.5);
    expect(s.dayKm).toEqual([10, 0, 12.5, 0, 0, 0, 20]);
    expect(s.runSeconds).toBe(42.5 * 300);
    expect(s.runCalories).toBe(1000);
    expect(s.sleepHours).toBe(7.5);
    expect(s.sleepMinutes).toBe(450);
    expect(s.sleepNights).toEqual([7, 8, null, null, null, null, null]);
    expect(s.restingHr).toBe(45);
    expect(s.lastWeek).toEqual({ km: 10, runs: 1, restingHr: 50 });
    expect(s.sources).toEqual({ garmin: true, strava: false });
  });
  it('Strava-only week: runs and km only — every other number is null, never 0', () => {
    const s = buildMeSummary(W, [run('2026-12-07', 8, 'strava', 400)], [{ date: '2026-12-07', sleep_seconds: 25000, resting_hr: 45 }])!;
    expect(s.runs).toBe(1);
    expect(s.km).toBe(8);
    expect(s.runSeconds).toBeNull();
    expect(s.runCalories).toBeNull();
    expect(s.sleepHours).toBeNull();
    expect(s.sleepMinutes).toBeNull();
    expect(s.sleepNights).toBeNull();
    expect(s.restingHr).toBeNull();
    expect(s.lastWeek.km).toBeNull();
  });
  it('no run in the window → null', () => {
    expect(buildMeSummary(W, [run('2026-12-01', 10)], [])).toBeNull();
  });
  it('push copy is gender-neutral Hebrew with an English twin', () => {
    const s = buildMeSummary(W, [run('2026-12-07', 8)], [])!;
    expect(pushCopy('he', s)).toEqual({ title: 'השבוע שלך מוכן', body: '8.0 ק״מ, ריצה אחת. לחיצה לעריכה ושיתוף.' });
    expect(pushCopy('en', s).body).toBe('8.0 km, 1 run. Tap to edit and share.');
  });
});

// ── Routes ──────────────────────────────────────────────────────────────────

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'role', 'status', 'notification_prefs'],
  athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'calories', 'source'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr'],
  app_settings: ['key', 'value', 'updated_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
type Caller = { athleteId: string | null; email: string; isStaff: boolean; isSuperUser: boolean; role: string; viewingAsBy?: string };
let caller: Caller | null;
const deny = (s: number) => new Response(JSON.stringify({ error: 'no', code: s === 401 ? 'unauthenticated' : 'staff_required' }), { status: s });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : { denied: deny(401), caller: null }),
  requireStaffCaller: async () => (!caller ? { denied: deny(401), caller: null }
    : caller.isStaff || caller.isSuperUser ? { denied: null, caller } : { denied: deny(403), caller }),
}));
let flagOn = true;
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-10' }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ groupNumberForAthlete: async () => 2 }));

const call = async (path: 'me' | 'settings' | 'admin', method: string, body?: unknown, qs = '') => {
  const mod = path === 'me' ? await import('@/app/api/week-summary/route')
    : path === 'settings' ? await import('@/app/api/week-summary/settings/route')
      : await import('@/app/api/admin/week-summary-default/route');
  const fn = (mod as unknown as Record<string, (r: Request) => Promise<Response>>)[method];
  const res = await fn(new Request(`http://x/api/x${qs}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
};

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  flagOn = true;
  caller = { athleteId: ME, email: 'me@example.test', isStaff: false, isSuperUser: false, role: 'runner' };
  db.tables.athletes.push(
    { id: ME, coach_id: 'club', name: 'Me', role: 'runner', status: 'active', notification_prefs: { mute: true } },
    { id: OTHER, coach_id: 'club', name: 'Other', role: 'runner', status: 'active', notification_prefs: null },
  );
  db.tables.athlete_activities.push(
    { id: 'a1', athlete_id: ME, activity_type: 'running', start_time: '2026-12-07T07:00:00', distance: 10000, duration: 3000, calories: 600, source: 'garmin' },
    { id: 'a2', athlete_id: OTHER, activity_type: 'running', start_time: '2026-12-07T07:00:00', distance: 30000, duration: 9000, calories: 2000, source: 'garmin' },
  );
  db.tables.athlete_wellness.push(
    { athlete_id: ME, date: '2026-12-07', sleep_seconds: 25200, resting_hr: 44 },
    { athlete_id: OTHER, date: '2026-12-07', sleep_seconds: 18000, resting_hr: 60 },
  );
});

describe('GET /api/week-summary', () => {
  it('401 without a session', async () => {
    caller = null;
    expect((await call('me', 'GET')).status).toBe(401);
  });
  it('404 while the flag is off', async () => {
    flagOn = false;
    const r = await call('me', 'GET');
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('not_found');
  });
  it('the caller\'s own week only, never cached', async () => {
    const r = await call('me', 'GET', undefined, `?athleteId=${OTHER}`);
    expect(r.status).toBe(200);
    expect(r.cache).toBe('private, no-store');
    expect(r.body.summary.km).toBe(10);
    expect(r.body.summary.sleepHours).toBe(7);
    expect(r.body.summary.restingHr).toBe(44);
    expect(r.body.window).toEqual({ range: 'sunSat', weekStart: '2026-12-06', weekEnd: '2026-12-12' });
    expect(r.body.unsupported).toEqual(['sleepScore', 'steps', 'stress']);
    expect(r.body.me).toEqual({ name: 'Me', group: 2 });
    expect(r.body.summary.runCalories).toBe(600); // not the other runner's 2000
  });
  it('staff read their OWN week too (no other-athlete path)', async () => {
    caller = { athleteId: ME, email: 'c@example.test', isStaff: true, isSuperUser: true, role: 'admin' };
    expect((await call('me', 'GET', undefined, `?athleteId=${OTHER}`)).body.summary.km).toBe(10);
  });
  it('in "view as" the answer has no sleep and no resting HR, and the rest is the same', async () => {
    db.tables.athlete_wellness.push({ athlete_id: ME, date: '2026-12-01', sleep_seconds: null, resting_hr: 50 });
    const own = (await call('me', 'GET')).body;
    expect(own.summary.sleepMinutes).toBe(420);
    expect(own.summary.restingHr).toBe(44);
    expect(own.summary.lastWeek.restingHr).toBe(50);
    caller = { ...caller!, viewingAsBy: 'staff@example.test' };
    const viewed = (await call('me', 'GET')).body;
    expect(viewed).toEqual({ ...own, summary: {
      ...own.summary, sleepHours: null, sleepMinutes: null, sleepNights: null, restingHr: null,
      lastWeek: { ...own.summary.lastWeek, restingHr: null },
    } });
    db.tables.athlete_activities.length = 0;
    expect((await call('me', 'GET')).body.summary).toBeNull();
  });
  it('range and weekStart', async () => {
    expect((await call('me', 'GET', undefined, '?range=monSun&weekStart=2026-12-07')).body.window.weekEnd).toBe('2026-12-13');
    expect((await call('me', 'GET', undefined, '?range=monSun&weekStart=2026-12-06')).status).toBe(400);
    expect((await call('me', 'GET', undefined, '?range=week')).status).toBe(400);
    expect((await call('me', 'GET', undefined, '?weekStart=2026-12-')).status).toBe(400);
  });
});

describe('/api/week-summary/settings', () => {
  it('PUT merges into notification_prefs and keeps the switches beside it; DELETE resets to the club', async () => {
    db.tables.app_settings.push({ key: 'week_summary_default', value: JSON.stringify({ cardStyle: 'tiles' }) });
    const put = await call('settings', 'PUT', { range: 'monSun', notifyAt: '19:00' });
    expect(put.status).toBe(200);
    expect(put.body.effective).toMatchObject({ cardStyle: 'tiles', range: 'monSun', notifyAt: '19:00' });
    expect(put.body.customised).toBe(true);
    const prefs = db.tables.athletes.find((a) => a.id === ME)!.notification_prefs;
    expect(prefs).toEqual({ mute: true, weekSummary: { range: 'monSun', notifyAt: '19:00' } });
    expect(db.tables.athletes.find((a) => a.id === OTHER)!.notification_prefs).toBeNull();
    const del = await call('settings', 'DELETE');
    expect(del.body).toMatchObject({ customised: false, mine: null, effective: { cardStyle: 'tiles', range: 'sunSat' } });
    expect(db.tables.athletes.find((a) => a.id === ME)!.notification_prefs).toEqual({ mute: true });
  });
  it('400 on a bad body', async () => {
    expect((await call('settings', 'PUT', { notifyAt: '7pm' })).status).toBe(400);
  });
});

describe('/api/admin/week-summary-default', () => {
  it('staff only', async () => {
    expect((await call('admin', 'PUT', { cardStyle: 'rows' })).status).toBe(403);
  });
  it('writes the club default and never a runner\'s row', async () => {
    caller = { athleteId: ME, email: 'c@example.test', isStaff: true, isSuperUser: false, role: 'coach' };
    db.tables.athletes.find((a) => a.id === OTHER)!.notification_prefs = { weekSummary: { cardStyle: 'list' } };
    const r = await call('admin', 'PUT', { cardStyle: 'rows', notifyAt: '09:30' });
    expect(r.status).toBe(200);
    expect(r.body.club).toMatchObject({ cardStyle: 'rows', notifyAt: '09:30', range: 'sunSat' });
    expect(db.tables.athletes.find((a) => a.id === OTHER)!.notification_prefs).toEqual({ weekSummary: { cardStyle: 'list' } });
    caller = { athleteId: OTHER, email: 'o@example.test', isStaff: false, isSuperUser: false, role: 'runner' };
    expect((await call('settings', 'GET')).body.effective.cardStyle).toBe('list');
  });
});
