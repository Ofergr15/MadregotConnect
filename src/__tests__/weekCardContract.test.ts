import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * CONTRACT for the iOS weekly-summary card (task 222, docs/contracts/week-card.md):
 * GET /api/week-story/card. The REAL route and the REAL pure builders (buildWeekSummary with
 * best-of-week, buildWeekCompare); only auth and the two DB loaders are faked.
 *
 * The SHAPE below is the contract. A field renamed, removed or retyped fails here — that is a
 * breaking change for a shipped app build and needs WEEK_CARD_VERSION bumped, not this test
 * edited. A new field fails too, on purpose: add it here and to the doc in the same PR.
 */

const ME = 'a0000000-0000-4000-8000-000000000001';
const OTHER = 'a0000000-0000-4000-8000-000000000002';

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

const { buildWeekSummary } = await import('@/lib/week-story/summary');
const { buildWeekCompare } = await import('@/lib/week-story/compare');

const loadWeekSummary = vi.fn();
const loadWeekCompare = vi.fn();
vi.mock('@/lib/week-story/server', () => ({ loadWeekSummary: (...a: unknown[]) => loadWeekSummary(...a) }));
vi.mock('@/lib/week-story/compare-server', () => ({ loadWeekCompare: (...a: unknown[]) => loadWeekCompare(...a) }));

const { GET } = await import('@/app/api/week-story/card/route');
const { WEEK_CARD_VERSION } = await import('@/lib/week-story/ios-card');

const WEEK = '2026-11-16'; // a Monday
const w = { weekStart: WEEK, weekEnd: '2026-11-22' };

function realSummary(withPlan = true) {
  return buildWeekSummary({
    window: w,
    runs: [
      { day: '2026-11-16', km: 8, seconds: 2700, fastestKmSeconds: 290 },
      { day: '2026-11-17', km: 12, seconds: 4000, fastestKmSeconds: 280 },
      { day: '2026-11-20', km: 21.1, seconds: 7000 },
      { day: '2026-11-10', km: 30, seconds: 10000 },
    ],
    plan: withPlan ? { plannedKm: 45, km: 41.1, sessionsPlanned: 4, sessionsDone: 3, missed: [{ dayOfWeek: 6, plannedKm: 4 }] } : null,
    records: [],
    packRank: null,
  });
}
function realCompare() {
  const g = 'g1';
  const others = ['b1', 'b2', 'b3'];
  return buildWeekCompare({
    weekStart: WEEK,
    athleteId: ME,
    myRuns: [{ day: '2026-11-16', km: 8 }, { day: '2026-11-17', km: 12 }, { day: '2026-11-20', km: 21.1 }, { day: '2026-11-10', km: 30 }],
    clubRuns: [
      { athleteId: ME, day: '2026-11-16', km: 41.1 },
      ...others.map((id, i) => ({ athleteId: id, day: '2026-11-18', km: 20 + i * 10 })),
    ],
    memberGroup: new Map([[ME, g], ...others.map((id) => [id, g] as [string, string])]),
    groups: [{ id: g, name: 'קבוצה 2' }],
  });
}

const as = (athleteId: string | null, staff = false) => resolveVerifiedCaller.mockResolvedValue({
  denied: null, caller: { athleteId, isStaff: staff, isSuperUser: false, email: 'x@y', role: staff ? 'coach' : 'runner' },
});
const get = (qs = '') => GET(new Request(`http://x/api/week-story/card${qs}`));

// ── the shape ────────────────────────────────────────────────────────────────
type T = 'string' | 'number' | 'boolean' | 'null';
type Shape = T | `${T}|${T}` | { [k: string]: Shape } | [Shape] | { nullable: { [k: string]: Shape } };
const NUM_OR_NULL = 'number|null' as const;
const CARD: Shape = {
  v: 'number', weekStart: 'string', weekEnd: 'string',
  km: 'number', runs: 'number', seconds: 'number', paceSeconds: NUM_OR_NULL,
  dayKm: ['number'], lastWeekKm: NUM_OR_NULL,
  vsPlan: { nullable: {
    planWeek: 'string', share: 'number', sessionsDone: NUM_OR_NULL, sessionsPlanned: NUM_OR_NULL,
    missed: [{ dayOfWeek: 'number', plannedKm: 'number' }],
    plannedKm: NUM_OR_NULL, ranKm: NUM_OR_NULL,
  } },
  best: {
    longestRun: { nullable: { day: 'string', km: 'number' } },
    fastestKm: { nullable: { day: 'string', seconds: 'number' } },
    dayStreak: 'number', weekStreak: 'number',
  },
  group: { nullable: {
    groupId: 'string', name: 'string', runners: 'number', avgKm: 'number', medianKm: 'number',
    myKm: 'number', myRank: NUM_OR_NULL, vsAvgPct: NUM_OR_NULL,
  } },
  trend: { avg4Km: NUM_OR_NULL, deltaPct: NUM_OR_NULL, direction: 'string|null' },
  highlight: { kind: 'string', text: 'string', biggestInWeeks: 'number' },
};

function check(value: unknown, shape: Shape, path = 'card'): void {
  if (typeof shape === 'string') {
    const kinds = shape.split('|');
    const actual = value === null ? 'null' : typeof value;
    expect(kinds, `${path} is ${actual}`).toContain(actual);
    return;
  }
  if (Array.isArray(shape)) {
    expect(Array.isArray(value), `${path} is an array`).toBe(true);
    (value as unknown[]).forEach((v, i) => check(v, shape[0], `${path}[${i}]`));
    return;
  }
  if ('nullable' in shape && Object.keys(shape).length === 1) {
    if (value === null) return;
    return check(value, shape.nullable as Shape, path);
  }
  expect(value !== null && typeof value === 'object', `${path} is an object`).toBe(true);
  expect(Object.keys(value as object).sort(), `${path} keys`).toEqual(Object.keys(shape).sort());
  for (const [k, s] of Object.entries(shape)) check((value as Record<string, unknown>)[k], s as Shape, `${path}.${k}`);
}

beforeEach(() => {
  as(ME);
  loadWeekSummary.mockReset().mockResolvedValue(realSummary());
  loadWeekCompare.mockReset().mockResolvedValue(realCompare());
});

describe('GET /api/week-story/card — contract', () => {
  it('a full week matches the pinned shape, with every section filled', async () => {
    const res = await get(`?weekStart=${WEEK}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const { card, ...rest } = await res.json();
    expect(Object.keys(rest)).toEqual([]);
    check(card, CARD);
    expect(card.v).toBe(WEEK_CARD_VERSION);
    expect(card).toMatchObject({ weekStart: WEEK, weekEnd: '2026-11-22', km: 41.1, runs: 3 });
    expect(card.dayKm).toHaveLength(7);
    expect(card.dayKm[0]).toBe(8); // Monday first
    expect(card.vsPlan).toMatchObject({ planWeek: '2026-11-15', sessionsDone: 3, sessionsPlanned: 4 });
    expect(card.best.longestRun).toEqual({ day: '2026-11-20', km: 21.1 });
    expect(card.best.fastestKm).toEqual({ day: '2026-11-17', seconds: 280 });
    expect(card.group).toMatchObject({ name: 'קבוצה 2', runners: 4, myRank: 1 });
    expect(['up', 'down', 'steady', null]).toContain(card.trend.direction);
  });

  it('no plan, no group, compare failing: the nullable sections are null and the shape holds', async () => {
    loadWeekSummary.mockResolvedValue(realSummary(false));
    loadWeekCompare.mockRejectedValue(new Error('db down'));
    const { card } = await (await get(`?weekStart=${WEEK}`)).json();
    check(card, CARD);
    expect(card.vsPlan).toBeNull();
    expect(card.group).toBeNull();
    expect(card.trend).toEqual({ avg4Km: null, deltaPct: null, direction: null });
  });

  it('no run that week → { card: null }', async () => {
    loadWeekSummary.mockResolvedValue(null);
    expect(await (await get(`?weekStart=${WEEK}`)).json()).toEqual({ card: null });
  });

  it('the summary and the comparison read the SAME Monday–Sunday week', async () => {
    await get(`?weekStart=${WEEK}`);
    expect(loadWeekSummary.mock.calls[0][2]).toEqual(w);
    expect(loadWeekCompare.mock.calls[0][2]).toBe(WEEK);
  });
});

describe('GET /api/week-story/card — access and input', () => {
  it('a runner naming someone else still gets their own card', async () => {
    await get(`?weekStart=${WEEK}&athleteId=${OTHER}`);
    expect(loadWeekSummary.mock.calls[0][1]).toBe(ME);
    expect(loadWeekCompare.mock.calls[0][1]).toBe(ME);
  });

  it('staff may read anyone’s', async () => {
    as(ME, true);
    await get(`?weekStart=${WEEK}&athleteId=${OTHER}`);
    expect(loadWeekSummary.mock.calls[0][1]).toBe(OTHER);
  });

  it('weekStart must be a Monday and not in the future', async () => {
    expect((await get('?weekStart=2026-11-15')).status).toBe(400);
    expect((await get('?weekStart=junk')).status).toBe(400);
    expect((await get('?weekStart=2099-01-05')).status).toBe(400);
  });

  it('default week = a closed Monday–Sunday week', async () => {
    await get();
    const win = loadWeekSummary.mock.calls[0][2] as { weekStart: string; weekEnd: string };
    expect(new Date(`${win.weekStart}T12:00:00Z`).getUTCDay()).toBe(1);
    expect(new Date(`${win.weekEnd}T12:00:00Z`).getUTCDay()).toBe(0);
  });

  it('no athlete identity → { card: null }, no read', async () => {
    as(null);
    expect(await (await get()).json()).toEqual({ card: null });
    expect(loadWeekSummary).not.toHaveBeenCalled();
  });
});
