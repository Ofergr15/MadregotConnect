import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * The three handlers the native app called that the routes did not export (each was a 405 on every call):
 *   GET /api/day-session/late      the "coach is late" banner on השבוע, polled every minute
 *   GET /api/academy/self-report   the trainee home's report prefill
 *   PUT /api/plans/nutrition       the staff nutrition editor's in-place save
 * Each keeps the gate of its route's other handlers and answers in the shape the native client parses.
 */

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-12-15T14:00:00+02:00'));
afterAll(() => { vi.useRealTimers(); });

const TODAY = '2026-12-15';

// ── shared mocks ─────────────────────────────────────────────────────────────────────
const forbid = () => NextResponse.json({ error: 'Forbidden' }, { status: 403 });
const unauth = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

const session = vi.hoisted(() => ({ ok: true as boolean, user: {} as Record<string, unknown> }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (session.ok ? { ok: true, user: session.user } : { ok: false, status: 401 }),
  authError: () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
}));

const verified = vi.hoisted(() => ({ denied: null as Response | null, athleteId: null as string | null, staff: false }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: verified.denied, caller: { athleteId: verified.athleteId, isStaff: false } }),
  requireStaffCaller: async () => (verified.staff ? { denied: null, caller: { athleteId: 'coach', isStaff: true } } : { denied: forbid(), caller: {} }),
  requireMember: async () => null,
}));

const ds = vi.hoisted(() => ({
  readDaySession: vi.fn(), callOffLate: vi.fn(), setLate: vi.fn(), lateRecipients: vi.fn(), sendLatePush: vi.fn(),
}));
vi.mock('@/lib/day-session/server', () => ds);

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

beforeEach(() => {
  session.ok = true;
  session.user = { isSuperUser: false, role: 'runner', roles: ['runner'] };
  verified.denied = null;
  verified.athleteId = null;
  verified.staff = false;
  for (const f of Object.values(ds)) f.mockReset();
});

// ── GET /api/day-session/late ────────────────────────────────────────────────────────
describe('GET /api/day-session/late', () => {
  const late = { minutes: 10, note: 'parking', at: '2026-12-15T15:50:00Z' };
  const row = (over: Record<string, unknown> = {}) => ({
    id: 's1', date: TODAY, startTime: '18:30', publishedAt: '2026-12-14T10:00:00Z', steps: null, late, ...over,
  });
  const get = (q: string) => import('@/app/api/day-session/late/route').then(({ GET }) => GET(new Request(`http://x/api/day-session/late${q}`)));

  it('needs a session and a calendar date', async () => {
    session.ok = false;
    expect((await get(`?date=${TODAY}`)).status).toBe(401);
    session.ok = true;
    expect((await get('')).status).toBe(400);
    expect((await get('?date=15.12')).status).toBe(400);
  });

  it('answers the notice in the shape the native banner parses (date + both clock times)', async () => {
    session.user = { isSuperUser: true };
    ds.readDaySession.mockResolvedValue({ setup: true, session: row() });
    const res = await get(`?date=${TODAY}`);
    expect(res.status).toBe(200);
    expect((await res.json()).late).toEqual({ ...late, date: TODAY, originalStartsAt: '18:30', startsAt: '18:40' });
  });

  it('no notice, no row, or migration not pasted: late null (the banner stays quiet)', async () => {
    session.user = { isSuperUser: true };
    ds.readDaySession.mockResolvedValue({ setup: true, session: row({ late: null }) });
    expect((await (await get(`?date=${TODAY}`)).json()).late).toBeNull();
    ds.readDaySession.mockResolvedValue({ setup: true, session: null });
    expect((await (await get(`?date=${TODAY}`)).json()).late).toBeNull();
    ds.readDaySession.mockResolvedValue({ setup: false, session: null });
    expect((await (await get(`?date=${TODAY}`)).json()).late).toBeNull();
  });

  it('an editor reads an unpublished date; a non-editor sees only what the feed shows', async () => {
    session.user = { isSuperUser: true };
    ds.readDaySession.mockResolvedValue({ setup: true, session: row({ publishedAt: null }) });
    expect((await (await get(`?date=${TODAY}`)).json()).late).not.toBeNull();

    // A runner (DAY_SESSION_FOR_ALL decides whether they see day sessions at all; either way, nothing unpublished).
    session.user = { isSuperUser: false, role: 'runner', roles: ['runner'] };
    expect((await (await get(`?date=${TODAY}`)).json()).late).toBeNull();
    ds.readDaySession.mockResolvedValue({ setup: true, session: row({ date: '2026-12-25' }) });
    expect((await (await get('?date=2026-12-25')).json()).late).toBeNull();
  });

  it('a 500 never leaks the error', async () => {
    session.user = { isSuperUser: true };
    ds.readDaySession.mockRejectedValue(new Error('secret db detail'));
    const res = await get(`?date=${TODAY}`);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/secret/);
  });
});

// ── POST / DELETE /api/day-session/late: the reply the coach's sheet parses ─────────────
/**
 * A TS mirror of the native CoachLate.parse (native-private Features/CoachLate/CoachLateModel.swift):
 * nil unless `date`, a numeric `minutes` and an HH:MM `originalStartsAt`; `startsAt` falls back to
 * original + minutes; recipients defaults to 0. The sheet reads its own POST reply through this, so a
 * reply without date/originalStartsAt read as "no notice" right after posting.
 */
function parseCoachLate(j: Record<string, unknown> | null | undefined) {
  const hhmm = (v: unknown) => {
    if (typeof v !== 'string') return null;
    const p = v.slice(0, 5).split(':');
    if (p.length !== 2 || p[0].length > 2 || p[1].length !== 2) return null;
    const h = Number(p[0]); const m = Number(p[1]);
    return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h < 24 && m >= 0 && m < 60 ? h * 60 + m : null;
  };
  const fmt = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  if (!j || typeof j.date !== 'string' || typeof j.minutes !== 'number') return null;
  const orig = typeof j.originalStartsAt === 'string' ? j.originalStartsAt.slice(0, 5) : null;
  const o = hhmm(orig);
  if (orig === null || o === null) return null;
  const minutes = j.minutes;
  const own = typeof j.startsAt === 'string' && hhmm(j.startsAt) !== null ? j.startsAt.slice(0, 5) : null;
  const startsAt = own ?? (minutes >= 0 && o + minutes < 24 * 60 ? fmt(o + minutes) : orig);
  return {
    date: j.date, minutes, startsAt, originalStartsAt: orig,
    note: typeof j.note === 'string' && j.note ? j.note : null,
    recipients: typeof j.recipients === 'number' ? j.recipients : 0,
  };
}

describe('POST / DELETE /api/day-session/late (reply shape)', () => {
  const row = { id: 's1', date: TODAY, startTime: '18:30', publishedAt: '2026-12-14T10:00:00Z', steps: null, late: null };
  const post = (body: unknown) => import('@/app/api/day-session/late/route')
    .then(({ POST }) => POST(new Request('http://x/api/day-session/late', { method: 'POST', body: JSON.stringify(body) })));

  beforeEach(() => {
    verified.staff = true;
    ds.readDaySession.mockResolvedValue({ setup: true, session: row });
    ds.setLate.mockImplementation(async (_d: string, late: unknown) => ({ ...row, late }));
    ds.lateRecipients.mockResolvedValue(['r1', 'r2', 'r3']);
    ds.sendLatePush.mockResolvedValue(3);
  });

  it('POST answers late in GET\'s shape, so CoachLate.parse reads the notice it just posted', async () => {
    const res = await post({ date: TODAY, minutes: 15, note: 'parking' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.late).toMatchObject({ date: TODAY, minutes: 15, note: 'parking', originalStartsAt: '18:30', startsAt: '18:45', recipients: 3 });
    expect(parseCoachLate(body.late)).toEqual({
      date: TODAY, minutes: 15, startsAt: '18:45', originalStartsAt: '18:30', note: 'parking', recipients: 3,
    });
  });

  it('keeps the older fields (late.at, top-level recipients/notified/session) for older clients', async () => {
    const body = await (await post({ date: TODAY, minutes: 10 })).json();
    expect(typeof body.late.at).toBe('string');
    expect(body.late.note).toBeNull();
    expect(body.recipients).toBe(3);
    expect(body.notified).toBe(3);
    expect(body.session.late).toMatchObject({ minutes: 10 });
    expect(parseCoachLate(body.late)?.startsAt).toBe('18:40');
  });

  it('the reply shape matches GET for the same stored notice', async () => {
    const posted = (await (await post({ date: TODAY, minutes: 20 })).json()).late;
    const stored = ds.setLate.mock.calls[0][1];
    session.user = { isSuperUser: true };
    ds.readDaySession.mockResolvedValue({ setup: true, session: { ...row, late: stored } });
    const { GET } = await import('@/app/api/day-session/late/route');
    const got = (await (await GET(new Request(`http://x/api/day-session/late?date=${TODAY}`))).json()).late;
    const { recipients, ...rest } = posted;
    expect(recipients).toBe(3);
    expect(rest).toEqual(got);
  });

  it('DELETE answers late: null, which the client reads as "no notice"', async () => {
    ds.setLate.mockResolvedValue({ ...row, late: null });
    const { DELETE } = await import('@/app/api/day-session/late/route');
    const res = await DELETE(new Request(`http://x/api/day-session/late?date=${TODAY}`, { method: 'DELETE' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.late).toBeNull();
    expect(parseCoachLate(body.late)).toBeNull();
  });
});

// ── GET /api/academy/self-report ─────────────────────────────────────────────────────
describe('GET /api/academy/self-report', () => {
  const ME = uid();
  const OTHER = uid();
  const get = (q: string) => import('@/app/api/academy/self-report/route').then(({ GET }) => GET(new Request(`http://x/api/academy/self-report${q}`)));
  const cols = ['athlete_id', 'workout_date', 'activity_id', 'rpe', 'effort', 'pain', 'pain_area', 'pain_level', 'note', 'read_at', 'created_at'];

  beforeEach(() => {
    db = createMemoryDb({ schema: { academy_trainee_reports: cols } });
    db.tables.academy_trainee_reports.push(
      { athlete_id: ME, workout_date: '2026-12-14', activity_id: 'a1', rpe: 6, effort: 'right', pain: true, pain_area: 'knee', pain_level: 3, note: 'ok' },
      { athlete_id: ME, workout_date: '2026-12-01', activity_id: null, rpe: 4, effort: null, pain: false, pain_area: null, pain_level: null, note: '' },
      { athlete_id: OTHER, workout_date: '2026-12-14', activity_id: 'x', rpe: 9, effort: 'too_hard', pain: false, pain_area: null, pain_level: null, note: 'not yours' },
    );
    verified.athleteId = ME;
  });

  it('keeps POST’s gate: signed out is denied, a non-athlete account is 403', async () => {
    verified.denied = unauth();
    expect((await get('?from=2026-12-13&to=2026-12-19')).status).toBe(401);
    verified.denied = null;
    verified.athleteId = null;
    expect((await get('?from=2026-12-13&to=2026-12-19')).status).toBe(403);
  });

  it('validates the window (dates, order, ≤ 62 days)', async () => {
    expect((await get('')).status).toBe(400);
    expect((await get('?from=2026-12-19&to=2026-12-13')).status).toBe(400);
    expect((await get('?from=2026-01-01&to=2026-12-19')).status).toBe(400);
  });

  it("answers the caller's own rows in the window, in the POST body's shape", async () => {
    const res = await get('?from=2026-12-13&to=2026-12-19');
    expect(res.status).toBe(200);
    expect((await res.json()).reports).toEqual([
      { workoutDate: '2026-12-14', activityId: 'a1', rpe: 6, effort: 'right', pain: true, painArea: 'knee', painLevel: 3, note: 'ok' },
    ]);
  });

  it('503 migration_pending without the table', async () => {
    db = createMemoryDb({ schema: {} });
    const res = await get('?from=2026-12-13&to=2026-12-19');
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('migration_pending');
  });
});

// ── PUT /api/plans/nutrition ─────────────────────────────────────────────────────────
describe('PUT /api/plans/nutrition', () => {
  const put = (body: unknown) => import('@/app/api/plans/nutrition/route').then(({ PUT }) =>
    PUT(new Request('http://x/api/plans/nutrition', { method: 'PUT', body: JSON.stringify(body) })));
  let COACH_ID: string;

  beforeEach(async () => {
    ({ COACH_ID } = await import('@/lib/constants'));
    db = createMemoryDb({ schema: { plans: ['id', 'coach_id', 'type', 'week_label', 'content', 'created_at'] } });
    db.tables.plans.push(
      { id: 'n1', coach_id: COACH_ID, type: 'nutrition', week_label: 'Week 1', content: 'old', created_at: '2026-12-01T00:00:00Z' },
      { id: 'w1', coach_id: COACH_ID, type: 'weekly', week_label: 'Week 1', content: 'training', created_at: '2026-12-01T00:00:00Z' },
    );
    session.user = { isStaff: true };
  });

  it('is staff-only, like POST and DELETE', async () => {
    session.user = { isStaff: false };
    expect((await put({ id: 'n1', week_label: 'W', content: 'c' })).status).toBe(403);
    session.ok = false;
    expect((await put({ id: 'n1', week_label: 'W', content: 'c' })).status).toBe(401);
    expect(db.tables.plans[0].content).toBe('old');
  });

  it('400 without an id, a label or content', async () => {
    expect((await put({ week_label: 'W', content: 'c' })).status).toBe(400);
    expect((await put({ id: 'n1', content: 'c' })).status).toBe(400);
    expect((await put({ id: 'n1', week_label: 'W' })).status).toBe(400);
  });

  it('edits the nutrition row in place and answers { plan }', async () => {
    const res = await put({ id: 'n1', week_label: 'Week 2', content: 'new' });
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toMatchObject({ id: 'n1', week_label: 'Week 2', content: 'new' });
    expect(db.tables.plans.find((p) => p.id === 'n1')).toMatchObject({ week_label: 'Week 2', content: 'new' });
  });

  it('never edits a plan that is not the coach’s nutrition row (404)', async () => {
    expect((await put({ id: 'w1', week_label: 'X', content: 'hijack' })).status).toBe(404);
    expect(db.tables.plans.find((p) => p.id === 'w1')!.content).toBe('training');
    expect((await put({ id: 'nope', week_label: 'X', content: 'y' })).status).toBe(404);
  });
});
