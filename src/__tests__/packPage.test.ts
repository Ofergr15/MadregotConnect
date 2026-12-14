import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findPackBySlug, formatPbTime, memberPb, packSlug, weekDays } from '@/lib/packs/pack-page';

/**
 * Roi 12.12 item 17 — GET /api/pack-page?slug= (native r-sub3-page): member gate, flag-off and
 * unknown-slug 404s, the exact shape the app decodes (PackPageModel.swift), and the boards'
 * privacy on best times (opt-out / hidden pace → pb null).
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let tables: Record<string, Row[]> = {};
let roster: Row[] = [];
let snapshot: unknown = null;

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
  enablementRows: async () => (flagOn ? [{ feature: 'native_pack_page', scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));
vi.mock('@/lib/records/server', () => ({ readRoster: async () => roster }));
vi.mock('@/lib/prs/club-records-store', () => ({ readClubRecords: async () => snapshot }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-15' }));

const member = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], athleteId: 'm1' };
const G4 = '4a4a4a4a-0000-4000-8000-000000000004';
const person = (id: string, name: string, extra: Row = {}) => ({ id, name, avatarUrl: null, groupId: G4, groupIndex: null, optOut: false, hidesPace: false, ...extra });

beforeEach(() => {
  caller = member; flagOn = true;
  tables = {
    groups: [{ id: G4, name: 'SUB 3', coach_id: 'c1' }, { id: 'g1', name: 'SUB 2:30', coach_id: 'c1' }],
    coaches: [{ id: 'c1', name: 'דן' }],
    weekly_plans: [{ athlete_id: null, week_start_date: '2026-12-13', status: 'pushed', created_at: 't', parsed_workouts: { workouts: [
      { dayOfWeek: 0, name: '12 ק״מ קל', steps: [] },
      { dayOfWeek: 2, name: 'x', workoutName: '3×3 ק״מ בקצב מרתון', steps: [] },
    ] } }],
    day_sessions: [{ session_date: '2026-12-18', title: 'ארוך 30 ק״מ', published_at: 'p' }, { session_date: '2026-12-17', title: 'טיוטה', published_at: null }],
  };
  roster = [
    person('m2', 'מאיה רון'),
    person('m1', 'יואב שחר'),
    person('m3', 'מסתיר קצב', { hidesPace: true }),
    person('m4', 'לא בטבלה', { optOut: true }),
    { ...person('o1', 'מדבוקה אחרת'), groupId: 'g1' },
  ];
  snapshot = { breaks: {
    fm: { m1: [{ date: 'd', seconds: 10900, activityId: 'a', activityName: null }, { date: 'd2', seconds: 10632, activityId: 'b', activityName: 'ולנסיה 2026' }], m3: [{ date: 'd', seconds: 10000, activityId: 'c', activityName: null }] },
    hm: { m2: [{ date: 'd', seconds: 5045, activityId: 'e', activityName: null }], m4: [{ date: 'd', seconds: 5000, activityId: 'f', activityName: null }] },
  } };
});
const req = (qs = '?slug=sub3') => new Request(`http://x/api/pack-page${qs}`);
const route = () => import('@/app/api/pack-page/route');

describe('pure rules', () => {
  it('slugs and finds packs', () => {
    expect(packSlug('SUB 3')).toBe('sub3');
    expect(packSlug('SUB 2:30')).toBe('sub230');
    const gs = [{ id: G4, name: 'SUB 3' }, { id: 'g1', name: 'Sub-3' }, { id: 'g2', name: 'Group 2' }];
    expect(findPackBySlug(gs, 'group2')?.id).toBe('g2');
    expect(findPackBySlug(gs, 'sub3')).toBeNull(); // two packs slug the same → ambiguous
    expect(findPackBySlug(gs, G4.toUpperCase())?.id).toBe(G4);
    expect(findPackBySlug(gs, '')).toBeNull();
  });
  it('formats times the app parses', () => {
    expect(formatPbTime(10632)).toBe('2:57:12');
    expect(formatPbTime(1170)).toBe('19:30');
  });
  it('picks the longest distance, best time', () => {
    expect(memberPb('m1', (snapshot as { breaks: never }).breaks)).toEqual({ distance: 'fm', label: 'מרתון · ולנסיה 2026', time: '2:57:12' });
    expect(memberPb('m2', (snapshot as { breaks: never }).breaks)).toEqual({ distance: 'hm', label: 'חצי מרתון', time: '1:24:05' });
    expect(memberPb('zz', (snapshot as { breaks: never }).breaks)).toBeNull();
    expect(memberPb('m1', null)).toBeNull();
  });
  it('seven days, a published day session wins', () => {
    const d = weekDays('2026-12-13', [{ dayOfWeek: 5, name: 'plan', steps: [] } as never], [{ session_date: '2026-12-18', title: 'one-day', published_at: 'p' }]);
    expect(d).toHaveLength(7);
    expect(d[5]).toEqual({ date: '2026-12-18', title: 'one-day' });
    expect(d[1]).toEqual({ date: '2026-12-14', title: null });
  });
});

describe('GET /api/pack-page', () => {
  it('401 without a session', async () => {
    caller = null;
    expect((await (await route()).GET(req())).status).toBe(401);
  });
  it('404 feature_off while the flag is off', async () => {
    flagOn = false;
    const res = await (await route()).GET(req());
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'feature_off' });
  });
  it('404 not_found for an unknown slug, 400 without one', async () => {
    const { GET } = await route();
    const res = await GET(req('?slug=sub4'));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'not_found' });
    expect((await GET(req(''))).status).toBe(400);
  });
  it('answers the shape the app decodes, privacy on best times', async () => {
    const res = await (await route()).GET(req());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.pack).toEqual({ slug: 'sub3', name: 'SUB 3', subtitle: null });
    expect(j.coach).toEqual({ name: 'דן', avatarUrl: null });
    expect(j.week.weekStart).toBe('2026-12-13');
    expect(j.week.days.map((d: { title: string | null }) => d.title)).toEqual(['12 ק״מ קל', null, '3×3 ק״מ בקצב מרתון', null, null, 'ארוך 30 ק״מ', null]);
    expect(j.members.map((m: { athleteId: string }) => m.athleteId).sort()).toEqual(['m1', 'm2', 'm3', 'm4']);
    const by = Object.fromEntries(j.members.map((m: { athleteId: string }) => [m.athleteId, m]));
    expect(by.m1).toEqual({ athleteId: 'm1', name: 'יואב שחר', avatarUrl: null, pb: { distance: 'fm', label: 'מרתון · ולנסיה 2026', time: '2:57:12' } });
    expect(by.m3.pb).toBeNull();
    expect(by.m4.pb).toBeNull();
    for (const m of j.members) expect(Object.keys(m).sort()).toEqual(['athleteId', 'avatarUrl', 'name', 'pb']);
  });
  it('the pack uuid works as a slug', async () => {
    expect((await (await route()).GET(req(`?slug=${G4}`))).status).toBe(200);
  });
});
