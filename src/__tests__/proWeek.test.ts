import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProWeek, parseProWeekInput } from '@/lib/pro/week';

/**
 * Roi 12.12 item 4 — GET /api/pro/week (member) + PUT /api/admin/pro/week (staff): gates, flag-off
 * 404, the shape the native ProWeek.parse reads (ProTabDemo.json is the fixture), "done" from the
 * caller's own strength runs, and the clean answers before migration 410.
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let missing = false;
let runsDown = false;
let tables: Record<string, Row[]> = {};
const upserts: Row[] = [];
const filtersSeen: Array<[string, string, unknown]> = [];

const missingErr = { code: '42P01', message: 'relation "pro_weeks" does not exist' };
function builder(table: string) {
  const filters: Array<[string, unknown]> = [];
  const b: Record<string, unknown> = {};
  const err = () => (table === 'pro_weeks' && missing ? missingErr : null);
  const rows = () => (tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push([c, v]); filtersSeen.push([table, c, v]); return b; };
  b.gte = () => b;
  b.lt = () => b;
  b.upsert = (row: Row) => { if (!err()) upserts.push(row); return Promise.resolve({ error: err() }); };
  b.maybeSingle = () => Promise.resolve(err() ? { data: null, error: err() } : { data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve(runsDown && table === 'athlete_activities'
    ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: rows(), error: null }).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller
    ? { denied: null, caller }
    : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null },
  requireStaffCaller: async () => {
    if (!caller) return { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null };
    if (!caller.isStaff && !caller.isSuperUser) return { denied: Response.json({ error: 'staff', code: 'staff_required' }, { status: 403 }), caller };
    return { denied: null, caller };
  },
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-15' }));

const staff = { isStaff: true, isSuperUser: false, role: 'coach', athleteId: 'dan' };
const runner = { isStaff: false, isSuperUser: false, role: 'runner', athleteId: 'r1' };

// The native demo answer (ProTabDemo.json) as a staff PUT body.
const week = {
  weekStart: '2026-12-13',
  focus: {
    why: 'שבוע בנייה לקראת ולנסיה',
    items: [
      { date: '2026-12-15', title: 'אינטרוולים', note: 'לרוץ בקצב של הדבוקה' },
      { date: '2026-12-18', title: 'ארוך משותף 22 ק״מ', note: null },
    ],
  },
  strength: {
    target: 2, durationMin: 20,
    sessions: [
      { date: '2026-12-14', title: 'יציבות ליבה', exercises: 6, note: 'אחרי הריצה הקלה' },
      { date: '2026-12-17', title: 'רגליים ומנוף', exercises: 5, note: null },
    ],
  },
  nutrition: { title: 'לקראת הארוך המשותף', body: 'ארוחת ערב עשירה בפחמימות' },
};

beforeEach(() => {
  caller = runner; flagOn = true; missing = false; runsDown = false; upserts.length = 0; filtersSeen.length = 0;
  tables = {
    pro_weeks: [{ week_start_date: '2026-12-13', focus: week.focus, strength: week.strength, nutrition: week.nutrition, author_id: 'dan' }],
    athletes: [{ id: 'dan', name: 'דן כהן' }],
    // r1's strength session on Tuesday answers Monday's planned session (the day-after rule).
    athlete_activities: [{ id: 'act1', athlete_id: 'r1', activity_type: 'strength_training', start_time: '2026-12-15T07:00:00+00:00', duration: 1200 }],
  };
});

const get = (qs = '') => new Request(`http://x/api/pro/week${qs}`);
const put = (body: unknown) => new Request('http://x/api/admin/pro/week', { method: 'PUT', body: JSON.stringify(body) });
const readRoute = () => import('@/app/api/pro/week/route');
const writeRoute = () => import('@/app/api/admin/pro/week/route');

describe('pure rules', () => {
  it('accepts the demo week and rejects dates outside it', () => {
    expect(parseProWeekInput(week).ok).toBe(true);
    expect(parseProWeekInput({ ...week, weekStart: '2026-12-14' })).toEqual({ ok: false, error: 'weekStart must be a Sunday YYYY-MM-DD' });
    expect(parseProWeekInput({ ...week, focus: { items: [{ date: '2026-12-20', title: 'x' }] } }).ok).toBe(false);
    expect(parseProWeekInput({ ...week, nutrition: { title: 'x' } }).ok).toBe(false);
    expect(parseProWeekInput({ ...week, strength: { sessions: [{ date: '2026-12-14', title: 'x', exercises: -1 }] } }).ok).toBe(false);
  });
  it('target defaults to the number of sessions', () => {
    const r = parseProWeekInput({ weekStart: '2026-12-13', strength: { sessions: week.strength.sessions } });
    expect(r.ok && r.value.strength?.target).toBe(2);
  });
  it('no row → the week only (the app shows the calm empty sections)', () => {
    expect(buildProWeek('2026-12-13', null, null, [])).toEqual({ weekStart: '2026-12-13', weekEnd: '2026-12-19' });
  });
});

describe('GET /api/pro/week', () => {
  it('401 without a session', async () => {
    caller = null;
    expect((await (await readRoute()).GET(get())).status).toBe(401);
  });
  it('404 feature_off while the flag is off', async () => {
    flagOn = false;
    const res = await (await readRoute()).GET(get());
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'feature_off' });
  });
  it('400 for a weekStart that is not a Sunday', async () => {
    expect((await (await readRoute()).GET(get('?weekStart=2026-12-15'))).status).toBe(400);
  });
  it('500 when the strength runs were not read: never "not done"', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    runsDown = true;
    const res = await (await readRoute()).GET(get());
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: 'internal' });
    quiet.mockRestore();
  });
  it('answers the shape ProWeek.parse reads, with the caller\'s own done', async () => {
    const res = await (await readRoute()).GET(get());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j).toEqual({
      weekStart: '2026-12-13', weekEnd: '2026-12-19',
      author: { name: 'דן' },
      focus: week.focus,
      strength: {
        target: 2, durationMin: 20,
        sessions: [
          { ...week.strength.sessions[0], done: true },
          { ...week.strength.sessions[1], done: false },
        ],
      },
      nutrition: week.nutrition,
    });
    // only the caller's own strength rows are read
    expect(filtersSeen).toContainEqual(['athlete_activities', 'athlete_id', 'r1']);
  });
  it('before migration 410: 200 with the week only', async () => {
    missing = true;
    const res = await (await readRoute()).GET(get());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ weekStart: '2026-12-13', weekEnd: '2026-12-19' });
  });
  it('a broken stored row degrades to the week only, not a 500', async () => {
    tables.pro_weeks[0].nutrition = { title: 'no body' };
    const res = await (await readRoute()).GET(get());
    expect(await res.json()).toEqual({ weekStart: '2026-12-13', weekEnd: '2026-12-19' });
  });
});

describe('PUT /api/admin/pro/week', () => {
  it('401 without a session, 403 for a runner', async () => {
    const { PUT } = await writeRoute();
    caller = null;
    expect((await PUT(put(week))).status).toBe(401);
    caller = runner;
    expect((await PUT(put(week))).status).toBe(403);
    expect(upserts).toHaveLength(0);
  });
  it('404 while the flag is off', async () => {
    caller = staff; flagOn = false;
    expect((await (await writeRoute()).PUT(put(week))).status).toBe(404);
  });
  it('400 on a bad body; saves a good one with the author', async () => {
    caller = staff;
    const { PUT } = await writeRoute();
    expect((await PUT(put({ weekStart: 'x' }))).status).toBe(400);
    const res = await PUT(put(week));
    expect(res.status).toBe(200);
    expect(upserts[0]).toMatchObject({ week_start_date: '2026-12-13', author_id: 'dan', nutrition: week.nutrition });
  });
  it('503 before migration 410', async () => {
    caller = staff; missing = true;
    const res = await (await writeRoute()).PUT(put(week));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'unavailable' });
  });
});
