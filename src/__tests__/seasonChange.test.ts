import { beforeEach, describe, expect, it, vi } from 'vitest';
import { endingStats, endingWindow, mayOpen, parseAnswer, parseDraft, pickNext, toPack, toSeason, type SeasonRow } from '@/lib/season/change';

/**
 * Set 12.12 B5 — season change (`native_season_change`, migration 413): the gates (401 / 403 / 404 flag off),
 * 400 on a bad answer, the answers before migration 413, and the JSON the app's SCParse decodes
 * (SeasonChangeModel.swift on r-season).
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let missing = false;
const records = vi.hoisted(() => ({ is: 'read' as 'read' | 'failed' | 'none' | 'old' }));
let tables: Record<string, Row[]> = {};
const writes: Array<{ table: string; op: string; row: Row }> = [];

const missingErr = { code: '42P01', message: 'relation "seasons" does not exist' };
function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let op: { kind: string; row: Row } | null = null;
  const b: Record<string, unknown> = {};
  const isSeasonTable = table === 'seasons' || table === 'season_answers';
  const err = () => (isSeasonTable && missing ? missingErr : null);
  const rows = () => (tables[table] || []).filter((r) => filters.every((f) => f(r)));
  const run = () => {
    if (err()) return { data: null, error: err() };
    if (op?.kind === 'update') {
      const hit = rows();
      hit.forEach((r) => Object.assign(r, op!.row));
      writes.push({ table, op: 'update', row: op.row });
      return { data: hit, error: null };
    }
    if (op?.kind === 'insert' || op?.kind === 'upsert') {
      const row = { id: `${table}-${writes.length + 1}`, opened_at: null, ends_on: null, ...op.row };
      (tables[table] ||= []).push(row);
      writes.push({ table, op: op.kind, row });
      return { data: [row], error: null };
    }
    return { data: rows(), error: null };
  };
  for (const m of ['select', 'order', 'limit', 'range', 'or', 'gte', 'lte', 'lt']) b[m] = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.in = (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; };
  b.is = (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; };
  b.not = (c: string) => { filters.push((r) => r[c] != null); return b; };
  b.update = (row: Row) => { op = { kind: 'update', row }; return b; };
  b.insert = (row: Row) => { op = { kind: 'insert', row }; return b; };
  b.upsert = (row: Row) => { op = { kind: 'upsert', row }; return Promise.resolve(run()); };
  b.single = () => { const r = run(); return Promise.resolve(r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null }); };
  b.maybeSingle = () => { const r = run(); return Promise.resolve(r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null }); };
  b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, ko);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => {
  const unauth = () => ({ denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null });
  return {
    resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : unauth()),
    requireStaffCaller: async () => {
      if (!caller) return unauth();
      if (!caller.isStaff && !caller.isSuperUser) return { denied: Response.json({ code: 'staff_required' }, { status: 403 }), caller };
      return { denied: null, caller };
    },
  };
});
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn, enablementRows: async () => [] }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set(['qa']) }));
vi.mock('@/lib/prs/club-records-store', () => ({
  readClubRecords: async () => (records.is === 'failed' ? Promise.reject(new Error('x')) : records.is === 'none' ? null : records.is === 'old' ? { buckets: [] } : { breaks: { '5k': { r1: [{ date: '2026-03-01T07:00:00', seconds: 1200 }], other: [{ date: '2026-03-01T07:00:00', seconds: 1 }] },
    '10k': { r1: [{ date: '2025-12-01T07:00:00', seconds: 2500 }, { date: '2026-06-01T07:00:00', seconds: 2450 }] } } }),
}));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-13' }));

const runner = { isStaff: false, isSuperUser: false, role: 'runner', athleteId: 'r1' };
const staff = { isStaff: true, isSuperUser: false, role: 'coach', athleteId: 'dan' };
const draft: Row = { id: 's27', name: 'עונת 2027', starts_on: '2027-01-04', ends_on: '2027-06-28', status: 'draft', opened_at: null };

beforeEach(() => {
  caller = runner; flagOn = true; missing = false; records.is = 'read'; writes.length = 0;
  tables = {
    seasons: [{ ...draft }],
    season_answers: [],
    groups: [{ id: 'g2', name: 'Group 2' }, { id: 'g1', name: 'Group 1' }],
    athletes: [
      { id: 'r1', name: 'נועה', group_id: 'g2', status: 'active' },
      { id: 'r2', name: 'איתי', group_id: 'g1', status: 'active' },
      { id: 'gone', name: 'x', group_id: 'g1', status: 'disconnected' },
      { id: 'qa', name: 'qa', group_id: 'g1', status: 'active' },
      { id: 'dan', name: 'דן', group_id: null, status: 'active' },
    ],
    athlete_activities: [
      { athlete_id: 'r1', start_time: '2026-02-01T07:00:00', distance: 10_000 },
      { athlete_id: 'r1', start_time: '2026-05-01T07:00:00', distance: 21_150 },
    ],
    weekly_plans: [{ week_start_date: '2027-01-03', coach_id: 'c1', athlete_id: null, status: 'pushed', created_at: '2026-12-10' }],
    coaches: [{ id: 'c1', name: 'דן' }],
  };
});
const req = (url: string, method = 'GET', body?: unknown) =>
  new Request(`http://x/api/${url}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const runnerRoute = () => import('@/app/api/season/next/route');
const answerRoute = () => import('@/app/api/season/next/answer/route');
const adminRoute = () => import('@/app/api/admin/season/next/route');
const openRoute = () => import('@/app/api/admin/season/next/open/route');

describe('pure rules', () => {
  const row = (over: Partial<SeasonRow>): SeasonRow => ({ id: 'x', name: 'n', starts_on: '2027-01-04', ends_on: null, status: 'draft', opened_at: null, ...over });
  it('season shape and weeks', () => {
    expect(toSeason(row({ ends_on: '2027-06-28' }))).toEqual({ id: 'x', name: 'n', startDate: '2027-01-04', endDate: '2027-06-28', weeks: 25, openedAt: null });
    expect(toSeason(row({})).weeks).toBeNull();
    expect(toPack({ id: 'g2', name: 'Group 2' })).toEqual({ id: 'g2', name: 'Group 2', groupIndex: 2 });
    expect(toPack({ id: 'g', name: 'דבוקה ללא מספר' })?.groupIndex).toBeNull();
  });
  it('answers and drafts', () => {
    expect(parseAnswer({ answer: 'move' })).toBe('move');
    expect(parseAnswer({ answer: 'stay' })).toBeNull();
    expect(parseAnswer(null)).toBeNull();
    expect(parseDraft({ name: ' עונת 2027 ', startDate: '2027-01-04' })).toEqual({ ok: true, row: { name: 'עונת 2027', starts_on: '2027-01-04', ends_on: null } });
    expect(parseDraft({ name: 'x', startDate: '2027-01-04', endDate: '2026-01-01' }).ok).toBe(false);
    expect(parseDraft({ name: '', startDate: '2027-01-04' }).ok).toBe(false);
  });
  it('next = the draft, else the open one; the ending window', () => {
    const open = row({ id: 'o', status: 'open', starts_on: '2026-01-05', opened_at: 't', name: 'עונת 2026' });
    const d = row({ id: 'd' });
    expect(pickNext([open, d])?.id).toBe('d');
    expect(pickNext([open])?.id).toBe('o');
    expect(endingWindow(d, [open, d], '2026-12-13')).toEqual({ name: 'עונת 2026', from: '2026-01-05', to: '2026-12-13' });
    expect(endingWindow(d, [d], '2027-02-01')).toEqual({ name: '2026', from: '2026-01-01', to: '2027-01-03' });
    // The week that holds 1 January starts on 27.12: still the end of 2026, not of 2025.
    const early = row({ id: 'd', starts_on: '2026-12-27' });
    expect(endingWindow(early, [early], '2026-12-28')).toEqual({ name: '2026', from: '2026-01-01', to: '2026-12-26' });
  });
  it('stats and the opening rule', () => {
    expect(endingStats([{ start_time: '2026-02-01T07:00:00', distance: 10_049 }, { start_time: '2025-01-01T07:00:00', distance: 5000 }],
      ['2026-03-01T07:00:00', '2025-03-01T07:00:00'], '2026-01-01', '2026-12-13')).toEqual({ km: 10, runs: 1, prs: 1 });
    const s = toSeason(row({}));
    expect(mayOpen(s, 1, '2026-12-12')).toBe(false);
    expect(mayOpen(s, 1, '2027-01-04')).toBe(true);
    expect(mayOpen(s, 0, '2026-12-12')).toBe(true);
    expect(mayOpen({ ...s, openedAt: 't' }, 0, '2027-01-04')).toBe(false);
  });
});

describe('gates', () => {
  it('401 without a session on all four', async () => {
    caller = null;
    expect((await (await runnerRoute()).GET(req('season/next'))).status).toBe(401);
    expect((await (await answerRoute()).POST(req('season/next/answer', 'POST', { answer: 'move' }))).status).toBe(401);
    expect((await (await adminRoute()).GET(req('admin/season/next'))).status).toBe(401);
    expect((await (await openRoute()).POST(req('admin/season/next/open', 'POST'))).status).toBe(401);
  });
  it('403 for a runner on the staff routes', async () => {
    expect((await (await adminRoute()).GET(req('admin/season/next'))).status).toBe(403);
    expect((await (await adminRoute()).PUT(req('admin/season/next', 'PUT', { name: 'x', startDate: '2027-01-04' }))).status).toBe(403);
    expect((await (await openRoute()).POST(req('admin/season/next/open', 'POST'))).status).toBe(403);
    expect(writes).toHaveLength(0);
  });
  it('404 feature_off while the flag is off', async () => {
    flagOn = false;
    const r = await (await runnerRoute()).GET(req('season/next'));
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ code: 'feature_off' });
    expect((await (await answerRoute()).POST(req('season/next/answer', 'POST', { answer: 'move' }))).status).toBe(404);
    caller = staff;
    expect((await (await adminRoute()).GET(req('admin/season/next'))).status).toBe(404);
    expect((await (await openRoute()).POST(req('admin/season/next/open', 'POST'))).status).toBe(404);
  });
});

describe('runner', () => {
  it('GET matches SCParse.runner', async () => {
    const j = await (await (await runnerRoute()).GET(req('season/next'))).json();
    expect(j).toEqual({
      season: { id: 's27', name: 'עונת 2027', startDate: '2027-01-04', endDate: '2027-06-28', weeks: 25, openedAt: null },
      me: { pack: { id: 'g2', name: 'Group 2', groupIndex: 2 }, answer: null },
      ending: { name: '2026', km: 31.2, runs: 2, prs: 2 },   // 5k in March + 10k in June; the 2025 break and another athlete's are not counted
    });
  });
  it.each(['failed', 'none', 'old'] as const)('records not read (%s): said, and never 0', async (is) => {
    records.is = is;
    const j = await (await (await runnerRoute()).GET(req('season/next'))).json();
    expect(j.ending).toEqual({ name: '2026', km: 31.2, runs: 2, prs: null });
    expect(j.missing).toEqual(['records']);
  });
  it('records read, and none of them the caller\'s: 0, and nothing is missing', async () => {
    caller = { ...runner, athleteId: 'r2' };
    const j = await (await (await runnerRoute()).GET(req('season/next'))).json();
    expect(j.ending.prs).toBe(0);
    expect(j).not.toHaveProperty('missing');
  });
  it('POST answer: 400 on a bad answer, then the caller\'s own row, then 409 once open', async () => {
    const { POST } = await answerRoute();
    expect((await POST(req('season/next/answer', 'POST', { answer: 'stay' }))).status).toBe(400);
    const ok = await POST(req('season/next/answer', 'POST', { answer: 'move', athleteId: 'r2' }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ me: { pack: { id: 'g2', name: 'Group 2', groupIndex: 2 }, answer: 'move' } });
    expect(tables.season_answers[0]).toMatchObject({ season_id: 's27', athlete_id: 'r1', answer: 'move' });   // body identity ignored
    tables.seasons[0].status = 'open'; tables.seasons[0].opened_at = 't';
    expect((await POST(req('season/next/answer', 'POST', { answer: 'continue' }))).status).toBe(409);
  });
  it('a member with no pack cannot answer', async () => {
    caller = { ...runner, athleteId: 'dan' };
    const r = await (await answerRoute()).POST(req('season/next/answer', 'POST', { answer: 'continue' }));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'no_pack' });
  });
});

describe('manager', () => {
  beforeEach(() => { caller = staff; });
  it('GET matches SCParse.manager; active members with a pack only', async () => {
    tables.season_answers = [{ season_id: 's27', athlete_id: 'r1', answer: 'continue' }];
    const j = await (await (await adminRoute()).GET(req('admin/season/next'))).json();
    expect(j.season).toMatchObject({ id: 's27', startDate: '2027-01-04' });
    expect(j.checklist).toEqual({ planWeeks: 1, planBy: 'דן', archiveOnOpen: true });
    expect(j.runners).toEqual([
      { athleteId: 'r2', name: 'איתי', pack: 'Group 1', answer: null },
      { athleteId: 'r1', name: 'נועה', pack: 'Group 2', answer: 'continue' },
    ]);
  });
  it('open: 409 not_ready while someone has not answered before the start date, then archives + opens', async () => {
    tables.seasons.push({ id: 's26', name: 'עונת 2026', starts_on: '2026-01-05', ends_on: null, status: 'open', opened_at: 't0' });
    const { POST } = await openRoute();
    const early = await POST(req('admin/season/next/open', 'POST'));
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ code: 'not_ready', notAnswered: 2 });
    tables.season_answers = [{ season_id: 's27', athlete_id: 'r1', answer: 'continue' }, { season_id: 's27', athlete_id: 'r2', answer: 'move' }];
    const r = await POST(req('admin/season/next/open', 'POST'));
    expect(r.status).toBe(200);
    expect((await r.json()).season).toMatchObject({ id: 's27', openedAt: expect.any(String) });
    expect(tables.seasons.find((s) => s.id === 's26')?.status).toBe('archived');
    expect(writes.every((w) => w.table === 'seasons')).toBe(true);   // no run, record or pack row written
  });
  it('PUT creates the draft when none exists', async () => {
    tables.seasons = [];
    const r = await (await adminRoute()).PUT(req('admin/season/next', 'PUT', { name: 'עונת 2027', startDate: '2027-01-04' }));
    expect(r.status).toBe(201);
    expect((await r.json()).season).toMatchObject({ name: 'עונת 2027', startDate: '2027-01-04', openedAt: null });
  });
});

describe('before migration 413', () => {
  beforeEach(() => { missing = true; });
  it('GETs answer an empty shape, POSTs 503', async () => {
    expect(await (await (await runnerRoute()).GET(req('season/next'))).json()).toEqual({
      season: null, me: { pack: { id: 'g2', name: 'Group 2', groupIndex: 2 }, answer: null }, ending: null,
    });
    expect((await (await answerRoute()).POST(req('season/next/answer', 'POST', { answer: 'move' }))).status).toBe(503);
    caller = staff;
    expect((await (await adminRoute()).GET(req('admin/season/next'))).status).toBe(404);
    expect((await (await openRoute()).POST(req('admin/season/next/open', 'POST'))).status).toBe(503);
    expect((await (await adminRoute()).PUT(req('admin/season/next', 'PUT', { name: 'x', startDate: '2027-01-04' }))).status).toBe(503);
  });
});
