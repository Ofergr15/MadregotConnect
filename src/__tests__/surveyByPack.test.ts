import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SURVEY_PACK_MIN_MEMBERS, surveyByPack } from '@/lib/survey-by-pack';
import { FEATURES } from '@/lib/features/flags';

/**
 * Gap 7 — GET /api/surveys/:id/by-pack: staff only (403 otherwise), flag `survey_by_pack`
 * (404 while off), counts per pack, packs under 4 members folded into `other`, never a name
 * or an athlete id in the answer, `seen` null (no per-survey read signal).
 */
type Row = Record<string, unknown>;
let denied: Response | null = null;
let flagOn = true;
let tables: Record<string, Row[]> = {};
let asked: string[] = [];
let unread = false;

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  const b: Record<string, unknown> = {};
  const rows = () => (tables[table] || []).filter((r) => filters.every((f) => f(r)));
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.in = (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; };
  b.order = () => b;
  b.range = (from: number, to: number) => Promise.resolve({ data: rows().slice(from, to + 1), error: null });
  b.maybeSingle = () => Promise.resolve({ data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
  return b;
}
const fakeDb = { from: (t: string) => builder(t) };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaff: async () => denied }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: flagOn ? [{ feature: 'survey_by_pack', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
}));
vi.mock('@/lib/surveys', () => ({ surveyAudienceIds: async (_db: unknown, _t: string, _id: unknown, o?: { orThrow?: boolean }) => { if (!unread) return asked; if (o?.orThrow) throw new Error('not read'); return []; } }));

const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const groups = [{ id: 'g1', name: 'SUB 2:30' }, { id: 'g2', name: 'Group 2' }, { id: 'g3', name: 'Group 3' }];

beforeEach(() => {
  denied = null; flagOn = true; unread = false;
  // g1: 5 members, g2: 4, g3: 2 (small), plus one runner with no pack.
  const g1 = ids('a', 5), g2 = ids('b', 4), g3 = ids('c', 2);
  asked = [...g1, ...g2, ...g3, 'n1'];
  tables = {
    surveys: [{ id: 's1', options_he: ['כן', 'לא'], audience_type: 'all', audience_id: null, anonymous: false, created_by: 'coach@x' }],
    athletes: [
      ...g1.map((id) => ({ id, name: `Name ${id}`, group_id: 'g1' })),
      ...g2.map((id) => ({ id, name: `Name ${id}`, group_id: 'g2' })),
      ...g3.map((id) => ({ id, name: `Name ${id}`, group_id: 'g3' })),
      { id: 'n1', name: 'Name n1', group_id: null },
    ],
    groups,
    survey_responses: [
      { id: 'r1', survey_id: 's1', athlete_id: 'a1', option_index: 0 },
      { id: 'r2', survey_id: 's1', athlete_id: 'a2', option_index: 0 },
      { id: 'r3', survey_id: 's1', athlete_id: 'a3', option_index: 1 },
      { id: 'r4', survey_id: 's1', athlete_id: 'b1', option_index: 1 },
      { id: 'r5', survey_id: 's1', athlete_id: 'c1', option_index: 0 },
      { id: 'r6', survey_id: 's1', athlete_id: 'c2', option_index: 1 },
      { id: 'r7', survey_id: 's1', athlete_id: 'n1', option_index: 1 },
      { id: 'r8', survey_id: 'other', athlete_id: 'a4', option_index: 0 },
    ],
  };
});

const req = () => new NextRequest('http://x/api/surveys/s1/by-pack', { headers: { authorization: 'Bearer t' } });
const ctx = (id = 's1') => ({ params: Promise.resolve({ id }) });

describe('surveyByPack (pure)', () => {
  const base = { optionCount: 2, groups, groupOf: (id: string) => (id.startsWith('a') ? 'g1' : id.startsWith('c') ? 'g3' : null) };

  it('keeps packs of at least 4 and folds smaller ones (and no pack) into other', () => {
    const r = surveyByPack({ ...base, asked: [...ids('a', 4), ...ids('c', 3), ...ids('n', 2)],
      responses: [{ athlete_id: 'a1', option_index: 0 }, { athlete_id: 'c1', option_index: 1 }, { athlete_id: 'n1', option_index: 1 }] });
    expect(SURVEY_PACK_MIN_MEMBERS).toBe(4);
    expect(r.packs.map((p) => p.groupId)).toEqual(['g1']);
    expect(r.packs[0]).toMatchObject({ members: 4, answered: 1, counts: [1, 0] });
    expect(r.other).toEqual({ packs: 1, members: 5, answered: 2, counts: [0, 2], suppressed: false });
    expect(r.totals).toEqual({ audience: 9, answered: 3, seen: null });
  });

  it('suppresses the other bucket when it is itself under 4', () => {
    const r = surveyByPack({ ...base, asked: [...ids('a', 4), ...ids('c', 2)],
      responses: [{ athlete_id: 'c1', option_index: 0 }] });
    expect(r.other).toEqual({ packs: 1, members: 2, answered: null, counts: null, suppressed: true });
  });

  it('counts a person once in answered on a multi-answer poll', () => {
    const r = surveyByPack({ ...base, asked: ids('a', 4),
      responses: [{ athlete_id: 'a1', option_index: 0 }, { athlete_id: 'a1', option_index: 1 }] });
    expect(r.packs[0]).toMatchObject({ answered: 1, counts: [1, 1] });
    expect(r.other).toBeNull();
    expect(r.totals.answered).toBe(1);
  });
});

describe('GET /api/surveys/:id/by-pack', () => {
  it('declares the flag default off', () => {
    expect(FEATURES.survey_by_pack.defaultEnabled).toBe(false);
  });

  it('refuses a non-staff caller with 403', async () => {
    denied = Response.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 });
    const { GET } = await import('@/app/api/surveys/[id]/by-pack/route');
    expect((await GET(req(), ctx())).status).toBe(403);
  });

  it('404 while the flag is off, and for an unknown survey', async () => {
    const { GET } = await import('@/app/api/surveys/[id]/by-pack/route');
    expect((await GET(req(), ctx('nope'))).status).toBe(404);
    flagOn = false;
    expect((await GET(req(), ctx())).status).toBe(404);
  });

  it('who was asked was not read: an error, not "asked 0"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    unread = true;
    const { GET } = await import('@/app/api/surveys/[id]/by-pack/route');
    expect((await GET(req(), ctx())).status).toBe(500);
  });

  it('answers counts per pack, the small pack and no pack merged and suppressed, no names or ids', async () => {
    const { GET } = await import('@/app/api/surveys/[id]/by-pack/route');
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.options).toEqual(['כן', 'לא']);
    expect(body.packs).toEqual([
      expect.objectContaining({ groupId: 'g1', members: 5, answered: 3, counts: [2, 1] }),
      expect.objectContaining({ groupId: 'g2', members: 4, answered: 1, counts: [0, 1] }),
    ]);
    expect(body.packs.some((p: { groupId: string }) => p.groupId === 'g3')).toBe(false);
    // g3 (2) + no pack (1) = 3, itself under 4: the bucket keeps its size only.
    expect(body.other).toEqual({ packs: 1, members: 3, answered: null, counts: null, suppressed: true });
    expect(body.totals).toEqual({ audience: 12, answered: 7, seen: null });
    expect(body.seenAvailable).toBe(false);
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/Name /);
    expect(text).not.toMatch(/"(a|b|c|n)\d"/);
    expect(text).not.toContain('coach@x');
  });
});
