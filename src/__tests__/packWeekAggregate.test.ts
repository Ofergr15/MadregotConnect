import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Feed v5 pack section (gaps 4-6, 22.12): GET /api/packs/:id/week-aggregate.
 * Pinned: the < 4 members rule (every number null, for staff too), the 403 for anyone outside
 * the pack, the flag, and the km / session arithmetic, which reuses the club summary's
 * per-athlete step (tallyAthleteWeek) and the trainee km chart's planned-km rule.
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let tables: Record<string, Row[]> = {};

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  const b: Record<string, unknown> = {};
  const rows = () => (tables[table] || []).filter((r) => filters.every((f) => f(r)));
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.is = (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; };
  b.in = (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; };
  b.gte = (c: string, v: string) => { filters.push((r) => String(r[c]) >= v); return b; };
  b.lte = (c: string, v: string) => { filters.push((r) => String(r[c]) <= v); return b; };
  b.order = () => b;
  b.limit = () => b;
  b.range = (from: number, to: number) => Promise.resolve({ data: rows().slice(from, to + 1), error: null });
  b.maybeSingle = () => Promise.resolve({ data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller ? { denied: null, caller } : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null },
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => flagOn,
  enablementRows: async () => (flagOn ? [{ feature: 'native_pack_week_aggregate', scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));

// Thursday 2026-12-17, 10:00 Israel. Plan week = Sun 12-13.
const NOW = new Date('2026-12-17T08:00:00Z');
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(NOW);

const { GET } = await import('@/app/api/packs/[id]/week-aggregate/route');
const { tallyAthleteWeek, buildPackWeekAggregate, PACK_MIN_MEMBERS } = await import('@/lib/club/pack-week');
const { FEATURES } = await import('@/lib/features/flags');

const P = 'pack-1';
const OTHER = 'pack-2';
const ath = (id: string, group_id = P, extra: Row = {}) => ({
  id, group_id, coach_id: 'c1', status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z', ...extra,
});
const run = (id: string, athlete_id: string, start_time: string, km: number, activity_type = 'running') => ({
  id, athlete_id, start_time, distance: km * 1000, duration: km * 300, moving_duration: km * 300,
  average_pace: 300, average_hr: 140, activity_type, source: 'garmin',
});
// Mon 10-12 km, Tue optional 5 km, Wed 8 km, Fri (future) 10 km.
const PLAN = {
  id: 'plan', coach_id: 'c1', athlete_id: null, status: 'pushed', week_start_date: '2026-12-13', created_at: '2026-12-12T10:00:00Z',
  parsed_workouts: { workouts: [
    { dayOfWeek: 1, name: 'Easy', distanceMinKm: 10, distanceMaxKm: 12, steps: [] },
    { dayOfWeek: 2, name: 'Option', optional: true, distanceMinKm: 5, steps: [] },
    { dayOfWeek: 3, name: 'Tempo', distanceMinKm: 8, steps: [] },
    { dayOfWeek: 5, name: 'Long', distanceMinKm: 10, steps: [] },
  ] },
};

const member = { isStaff: false, isSuperUser: false, role: 'runner', athleteId: 'a1' };
const outsider = { isStaff: false, isSuperUser: false, role: 'runner', athleteId: 'x1' };
const coach = { isStaff: true, isSuperUser: false, role: 'coach', athleteId: 'coach-athlete' };

function get(packId = P, query = '') {
  return GET(new Request(`https://madregot.app/api/packs/${packId}/week-aggregate${query}`), { params: Promise.resolve({ id: packId }) });
}

beforeEach(() => {
  caller = member; flagOn = true;
  tables = {
    groups: [{ id: P, name: 'Group 1' }, { id: OTHER, name: 'Group 2' }],
    athletes: [ath('a1'), ath('a2'), ath('a3'), ath('a4'), ath('x1', OTHER)],
    weekly_plans: [PLAN],
    athlete_activities: [
      run('r1', 'a1', '2026-12-14T05:00:00Z', 11),          // Mon, session done
      run('r2', 'a1', '2026-12-16T05:00:00Z', 8),           // Wed, session done
      run('r3', 'a2', '2026-12-14T05:00:00Z', 10),          // Mon, session done
      run('r4', 'a2', '2026-12-17T05:00:00Z', 5),           // Thu = today
      run('r5', 'a3', '2026-12-14T05:00:00Z', 30, 'cycling'), // a ride: not a run, not km
      run('r6', 'a1', '2026-12-08T05:00:00Z', 9),           // the week before
      run('r7', 'x1', '2026-12-14T05:00:00Z', 20),          // another pack
    ],
  };
});

describe('GET /api/packs/:id/week-aggregate — who', () => {
  it('a member of another pack gets 403 and no numbers', async () => {
    caller = outsider;
    const res = await get();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', code: 'not_member' });
  });

  it('a runner with no athlete row gets 403', async () => {
    caller = { ...member, athleteId: null };
    expect((await get()).status).toBe(403);
  });

  it('an unknown pack is 403 for a runner (no probing) and 404 for staff', async () => {
    expect((await get('nope')).status).toBe(403);
    caller = coach;
    expect((await get('nope')).status).toBe(404);
  });

  it('staff read any pack', async () => {
    caller = coach;
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).members).toBe(4);
  });

  it('unauthenticated → the session gate answer', async () => {
    caller = null;
    expect((await get()).status).toBe(401);
  });

  it('flag off → 404 feature_off, before any membership answer', async () => {
    flagOn = false;
    const res = await get();
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('feature_off');
    caller = outsider;
    expect((await get()).status).toBe(404);
  });

  it('the flag defaults off', () => {
    expect(FEATURES.native_pack_week_aggregate.defaultEnabled).toBe(false);
  });

  it('bad or future week → 400', async () => {
    expect((await get(P, '?week=2026-02-30')).status).toBe(400);
    expect((await get(P, '?week=2026-12-27')).status).toBe(400);
  });
});

describe('GET /api/packs/:id/week-aggregate — numbers', () => {
  it('km and sessions for the plan week, pack-level only', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    // Planned km: whole week, optional out, mid-point of each range: (11 + 8 + 10) x 4 members.
    // Its ends: only Monday was written as a range, (10 + 8 + 10) and (12 + 8 + 10) x 4.
    // Done km: runs only (the ride is out), the other pack out: 11 + 8 + 10 + 5.
    // Sessions: due before today = Mon + Wed (the optional one never counts) x 4 = 8; done a1 2, a2 1.
    expect(body).toEqual({
      packId: P, week: '2026-12-13', members: 4, hidden: false,
      sessionsPlanned: 8, sessionsDone: 3, sessionsDonePct: 38,
      kmPlanned: 116, kmPlannedMin: 112, kmPlannedMax: 120, kmDone: 34, kmDonePct: 29,
      ranThisWeek: 2, ranToday: 1,
      trend: [
        { weekStart: '2026-11-08', kmDone: 0, kmPlanned: 0, kmPlannedMin: 0, kmPlannedMax: 0, donePct: null },
        { weekStart: '2026-11-15', kmDone: 0, kmPlanned: 0, kmPlannedMin: 0, kmPlannedMax: 0, donePct: null },
        { weekStart: '2026-11-22', kmDone: 0, kmPlanned: 0, kmPlannedMin: 0, kmPlannedMax: 0, donePct: null },
        { weekStart: '2026-11-29', kmDone: 0, kmPlanned: 0, kmPlannedMin: 0, kmPlannedMax: 0, donePct: null },
        { weekStart: '2026-12-06', kmDone: 9, kmPlanned: 0, kmPlannedMin: 0, kmPlannedMax: 0, donePct: null },
        { weekStart: '2026-12-13', kmDone: 34, kmPlanned: 116, kmPlannedMin: 112, kmPlannedMax: 120, donePct: 29 },
      ],
    });
    // No names, no athlete ids anywhere in the payload.
    const text = JSON.stringify(body);
    for (const id of ['a1', 'a2', 'a3', 'a4', 'x1']) expect(text).not.toContain(`"${id}"`);
  });

  it('a past week: ranToday is null, week normalised to its Sunday', async () => {
    const body = await (await get(P, '?week=2026-12-09')).json();
    expect(body.week).toBe('2026-12-06');
    expect(body.ranToday).toBeNull();
    expect(body.kmDone).toBe(9);
    expect(body.ranThisWeek).toBe(1);
    expect(body.trend).toHaveLength(6);
  });

  it('an unapproved runner is not a member and cannot read it', async () => {
    tables.athletes = tables.athletes.map((a) => (a.id === 'a1' ? { ...a, approved: false } : a));
    expect((await get()).status).toBe(403);
    caller = coach;
    const body = await (await get()).json();
    expect(body.members).toBe(3);
  });
});

describe(`fewer than ${PACK_MIN_MEMBERS} members`, () => {
  it('every number is null, for a member and for staff', async () => {
    tables.athletes = tables.athletes.filter((a) => a.id !== 'a4');
    for (const c of [member, coach]) {
      caller = c;
      const body = await (await get()).json();
      expect(body).toEqual({
        packId: P, week: '2026-12-13', members: 3, hidden: true,
        sessionsPlanned: null, sessionsDone: null, kmPlanned: null, kmPlannedMin: null, kmPlannedMax: null, kmDone: null,
        kmDonePct: null, sessionsDonePct: null, ranThisWeek: null, ranToday: null, trend: null,
      });
    }
  });

  it('exactly 4 is shown', () => {
    const out = buildPackWeekAggregate({
      packId: P, lane: 1, weeks: ['2026-12-13'], today: '2026-12-17',
      members: ['m1', 'm2', 'm3', 'm4'].map((id) => ({ id, created_at: null })),
      planByWeek: new Map(), actsBy: new Map(),
    });
    expect(out.hidden).toBe(false);
    expect(out.kmDone).toBe(0);
    expect(out.kmDonePct).toBeNull();
  });
});

describe('tallyAthleteWeek (the club summary byPack step)', () => {
  const workouts = PLAN.parsed_workouts.workouts as never;
  const act = (id: string, date: string, km: number, activityType = 'running') =>
    ({ id, date, distance: km * 1000, duration: km * 300, activityType });

  it('sessions due before today only; km planned over the whole week', () => {
    const t = tallyAthleteWeek({ workouts, week: '2026-12-13', today: '2026-12-17', joined: null, acts: [act('1', '2026-12-14', 11)] });
    expect(t).toEqual({ plannedCount: 2, completedCount: 1, plannedM: 29000, plannedMinM: 28000, plannedMaxM: 30000, doneM: 11000, ran: true });
  });

  it('sessions before joining are not theirs, in either count', () => {
    const t = tallyAthleteWeek({ workouts, week: '2026-12-13', today: '2026-12-17', joined: '2026-12-15', acts: [] });
    expect(t.plannedCount).toBe(1); // Wed only
    expect(t.plannedM).toBe(18000); // Wed 8 + Fri 10
  });

  it('a ride is neither a run nor km; a run outside the week is ignored', () => {
    const t = tallyAthleteWeek({
      workouts, week: '2026-12-13', today: '2026-12-17', joined: null,
      acts: [act('1', '2026-12-14', 30, 'cycling'), act('2', '2026-12-20', 10)],
    });
    expect(t.doneM).toBe(0);
    expect(t.ran).toBe(false);
    expect(t.completedCount).toBe(0);
  });
});
