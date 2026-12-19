import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MONDAY_WEEK, SUNDAY_WEEK, type WeekStartDay } from '@/lib/utils';

// volume-history input rules (behaviour from 8bf0c1c0): unknown granularity → 400 before any
// read or auth; fractional counts are floored. Synthetic: auth + DB mocked.
// Issue #312 adds the generated week axis and the self-or-staff gate below; `mayActFor` is the
// REAL one there, only the session lookup (resolveVerifiedCaller) is faked.
const reads: string[] = [];
const h = vi.hoisted(() => ({
  // null = the input tests' default: signed out (401), and any table read throws.
  caller: null as null | Record<string, unknown>,
  activities: [] as Array<Record<string, unknown>>,
  startDay: null as null | WeekStartDay,
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const actual = await orig<typeof import('@/lib/auth/self-or-staff')>();
  return {
    resolveVerifiedCaller: async () => {
      reads.push('auth');
      if (!h.caller) return { denied: new Response('{}', { status: 401 }), caller: {} };
      return { denied: null, caller: h.caller };
    },
    mayActFor: actual.mayActFor,
  };
});
// Constructing the client is not a read; any table access is. With a caller set, the activities
// read answers h.activities (no `rpc` on this client, so the paged fallback is the path taken).
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => {
      reads.push(`db:${t}`);
      if (!h.caller || t !== 'athlete_activities') throw new Error('no reads');
      const q: any = {
        select: () => q, in: () => q, gte: () => q, order: () => q, range: () => q,
        returns: () => Promise.resolve({ data: h.activities, error: null }),
      };
      return q;
    },
  }),
}));
// Plan bands are not under test here; no plan row = no target on any column.
vi.mock('@/lib/plans/week-target-history', () => ({ fetchWeekTargets: async () => new Map() }));
// h.startDay null = the real preference reader (personal week start is OFF since settings rev 3).
vi.mock('@/lib/athletes/week-pref', async (orig) => {
  const actual = await orig<typeof import('@/lib/athletes/week-pref')>();
  return {
    ...actual,
    readWeekStartDay: async (db: any, id: string) => (h.startDay ?? (await actual.readWeekStartDay(db, id))),
  };
});

const call = async (q: string) => {
  const { GET } = await import('@/app/api/athletes/volume-history/route');
  return GET(new Request(`http://x/api/athletes/volume-history?${q}`) as any);
};

describe('volume-history inputs', () => {
  it('unknown granularity is 400 before auth or any table read', async () => {
    reads.length = 0;
    const r = await call('athleteId=a&granularity=bogus');
    expect(r.status).toBe(400);
    expect(reads).toEqual([]);
  });
  it('valid granularities pass the input check (reach auth)', async () => {
    for (const g of ['week', 'month', 'year']) {
      reads.length = 0;
      const r = await call(`athleteId=a&granularity=${g}&weeks=1.5`);
      expect(r.status).toBe(401);
      expect(reads).toContain('auth');
    }
  });
  it('the route floors counts and keeps the 53-week cap', async () => {
    const { readFileSync } = await import('fs');
    const src = readFileSync('src/app/api/athletes/volume-history/route.ts', 'utf8');
    expect(src).toMatch(/Math\.floor\(Number\(searchParams\.get\('weeks'\)\)\) \|\| 12, 1\), 53\)/);
    expect(src).toMatch(/Math\.floor\(Number\(searchParams\.get\('periods'\)\)\)/);
  });
});

// ── #312: generated 8-week axis + self-or-staff gate ───────────────────────────
const member = (athleteId: string | null) => ({
  email: 'm@x', isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'athlete', isCoreRunner: false,
});
const staff = { ...member(null), isStaff: true, role: 'coach' };
const superUser = { ...member('su'), isSuperUser: true };
const run = (startTime: string, km: number) => ({
  athlete_id: 'a', start_time: startTime, distance: km * 1000, duration: km * 300, activity_type: 'running', elevation_gain: 10,
});

// Wed 2026-12-16 10:00 Israel. Monday week = 12-14, Sunday week = 12-13.
const WED = new Date('2026-12-16T08:00:00Z');
const MON_AXIS = ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14'];
const SUN_AXIS = ['2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13'];

describe('volume-history week axis (#312)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WED);
    h.caller = member('a');
    h.activities = [];
    h.startDay = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    h.caller = null;
    h.activities = [];
    h.startDay = null;
  });

  it('8 weeks, oldest first, ending on the current Monday week; rest weeks are zeros, not gaps', async () => {
    h.activities = [run('2026-10-27T07:00:00', 10), run('2026-12-15T06:30:00', 12), run('2026-12-15T18:00:00', 5)];
    const r = await call('athleteId=a&weeks=8');
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.granularity).toBe('week');
    expect(body.weeksReturned).toBe(8);
    expect(body.series.map((s: any) => s.weekStart)).toEqual(MON_AXIS);
    expect(body.series.map((s: any) => s.km)).toEqual([10, 0, 0, 0, 0, 0, 0, 17]);
    expect(body.series.map((s: any) => s.runs)).toEqual([1, 0, 0, 0, 0, 0, 0, 2]);
    // Rest weeks are full zero rows, not partial objects.
    expect(body.series[3]).toEqual({ weekStart: '2026-11-16', km: 0, runs: 0, durationSec: 0, climbM: 0 });
    expect(body.peakKm).toBe(17);
    expect(body.avgKm).toBe(13.5); // average over weeks that had a run only
  });

  it('no runs at all: still all 8 columns, every one zero', async () => {
    const body = await (await call('athleteId=a&weeks=8')).json();
    expect(body.series.map((s: any) => s.weekStart)).toEqual(MON_AXIS);
    expect(body.series.every((s: any) => s.km === 0 && s.runs === 0)).toBe(true);
    expect(body.peakKm).toBe(0);
    expect(body.avgKm).toBe(0);
  });

  it('the athlete\'s stored week preference is ignored while PERSONAL_WEEK_START_ENABLED is off: Monday axis', async () => {
    const { PERSONAL_WEEK_START_ENABLED } = await import('@/lib/athletes/week-pref');
    expect(PERSONAL_WEEK_START_ENABLED).toBe(false);
    const body = await (await call('athleteId=a&weeks=8')).json();
    expect(body.series.map((s: any) => s.weekStart)).toEqual(MON_AXIS);
    // No athletes read for the preference (it would be reads 'db:athletes').
    expect(reads).not.toContain('db:athletes');
  });

  it('a Sunday-week athlete gets a Sunday axis, and a Sunday run lands in the week it starts', async () => {
    h.startDay = SUNDAY_WEEK;
    h.activities = [run('2026-12-13T07:00:00', 20), run('2026-12-12T21:30:00', 8)];
    const body = await (await call('athleteId=a&weeks=8')).json();
    expect(body.series.map((s: any) => s.weekStart)).toEqual(SUN_AXIS);
    // Sat 21:30 wall clock stays in the Sunday-12-06 week; Sun 12-13 opens the current one.
    expect(body.series.map((s: any) => s.km)).toEqual([0, 0, 0, 0, 0, 0, 8, 20]);
  });

  it('the same Sunday run on a Monday week belongs to the week before', async () => {
    h.startDay = MONDAY_WEEK;
    h.activities = [run('2026-12-13T07:00:00', 20)];
    const body = await (await call('athleteId=a&weeks=8')).json();
    expect(body.series.map((s: any) => s.weekStart)).toEqual(MON_AXIS);
    expect(body.series.map((s: any) => s.km)).toEqual([0, 0, 0, 0, 0, 0, 20, 0]);
  });

  it('"current week" is the Israel date: Sunday 01:00 Israel (still Saturday UTC) opens a new Sunday week', async () => {
    vi.setSystemTime(new Date('2026-12-12T23:00:00Z'));
    h.startDay = SUNDAY_WEEK;
    const sun = await (await call('athleteId=a&weeks=8')).json();
    expect(sun.series.at(-1).weekStart).toBe('2026-12-13');
    h.startDay = MONDAY_WEEK;
    const mon = await (await call('athleteId=a&weeks=8')).json();
    expect(mon.series.at(-1).weekStart).toBe('2026-12-07');
  });

  it('a run after the axis (later this week, clock skew) is dropped, not appended', async () => {
    h.activities = [run('2026-12-21T07:00:00', 9)];
    const body = await (await call('athleteId=a&weeks=8')).json();
    expect(body.weeksReturned).toBe(8);
    expect(body.series.map((s: any) => s.km)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe('volume-history self-or-staff gate (#312)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WED);
    h.activities = [run('2026-12-15T06:30:00', 12)];
    h.startDay = null;
    reads.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    h.caller = null;
    h.activities = [];
  });

  it('self: 200 with their numbers', async () => {
    h.caller = member('a');
    const r = await call('athleteId=a&weeks=8');
    expect(r.status).toBe(200);
    expect((await r.json()).series.at(-1).km).toBe(12);
  });

  it('another member naming someone else\'s athleteId: 403, and no activity read happens', async () => {
    h.caller = member('b');
    const r = await call('athleteId=a&weeks=8');
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'forbidden' });
    expect(reads.filter((x) => x.startsWith('db:'))).toEqual([]);
  });

  it('every granularity is gated the same way for another member', async () => {
    h.caller = member('b');
    for (const g of ['week', 'month', 'year']) {
      reads.length = 0;
      expect((await call(`athleteId=a&granularity=${g}`)).status).toBe(403);
      expect(reads.filter((x) => x.startsWith('db:'))).toEqual([]);
    }
  });

  it('a member with no athlete row cannot read anyone (null never equals an id)', async () => {
    h.caller = member(null);
    expect((await call('athleteId=a')).status).toBe(403);
  });

  it('staff: 200 for any athlete', async () => {
    h.caller = staff;
    const r = await call('athleteId=a&weeks=8');
    expect(r.status).toBe(200);
    expect((await r.json()).series.at(-1).km).toBe(12);
  });

  it('super user: 200 for any athlete', async () => {
    h.caller = superUser;
    expect((await call('athleteId=a&weeks=8')).status).toBe(200);
  });

  it('signed out: 401, and no table is read', async () => {
    h.caller = null;
    const r = await call('athleteId=a&weeks=8');
    expect(r.status).toBe(401);
    expect(reads).toEqual(['auth']);
  });

  it('no athleteId: 400 before auth (pinned: a signed-out caller sees 400, not 401)', async () => {
    h.caller = null;
    const r = await call('weeks=8');
    expect(r.status).toBe(400);
    expect(reads).toEqual([]);
  });
});
