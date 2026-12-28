import { describe, expect, it, vi } from 'vitest';

/**
 * The staff summary reads every review in its range, not the first thousand (a select stops at 1000
 * rows and reports that as success; lib/supabase/paginate.ts).
 */

vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => ({ name: 'Intervals', type: 'interval' }) }));
const presence = vi.hoisted(() => ({ marks: {} as Record<string, { present: boolean }> }));
vi.mock('@/lib/attendance/real-server', () => ({
  sessionsBetween: async () => [],
  presenceBetween: async (_db: unknown, from: string) => ({ [from]: presence.marks }),
}));

const TUE = '2026-12-15';
const TOTAL = 1005;
const reviewRows = Array.from({ length: TOTAL }, (_, i) => ({
  athlete_id: `a${i}`, kind: 'session', review_date: TUE, rpe: 7, comment: null, answers: {}, anonymous: true,
  created_at: 'x', updated_at: null,
}));

/** A chainable stand-in: `range` pages session_reviews the way PostgREST would, capped at 1000. */
function fakeDb(rows = reviewRows, failing?: string, tables: Record<string, unknown[]> = {}) {
  const ranges: Array<[number, number]> = [];
  const from = (table: string) => {
    let range: [number, number] | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'lte', 'lt', 'in', 'order', 'like', 'not', 'limit']) q[m] = () => q;
    q.range = (a: number, b: number) => { range = [a, b]; ranges.push(range); return q; };
    q.then = (resolve: (v: unknown) => void) => {
      if (table === failing) return resolve({ data: null, error: { message: 'timeout' } });
      if (table !== 'session_reviews') return resolve({ data: tables[table] ?? [], error: null });
      const [a, b] = range ?? [0, 999];
      resolve({ data: rows.slice(a, Math.min(b + 1, a + 1000)), error: null });
    };
    return q;
  };
  return { db: { from }, ranges };
}

describe('summariesBetween', () => {
  it('counts every review past the first thousand', async () => {
    const { summariesBetween } = await import('@/lib/session-review/server');
    const { db, ranges } = fakeDb();
    const out = await summariesBetween(db as never, TUE, TUE, TUE);
    expect(out.sessions).toHaveLength(1);
    expect(out.sessions[0].answered).toBe(TOTAL);
    expect(ranges.length).toBeGreaterThan(1);
  });

  it('fails rather than showing named answers as anonymous when the names cannot be read', async () => {
    const { summariesBetween } = await import('@/lib/session-review/server');
    const named = [{ ...reviewRows[0], anonymous: false }];
    const { db } = fakeDb(named, 'athletes');
    await expect(summariesBetween(db as never, TUE, TUE, TUE)).rejects.toBeTruthy();
  });

  it('a question taken down shows only when an answer staff may read replied to it', async () => {
    const { summariesBetween } = await import('@/lib/session-review/server');
    const gone = { id: 'gone', kind: 'session', review_date: null, question: 'Old?', options: ['Yes', 'No'], active: false, created_at: '2026-12-01T08:00:00Z' };
    const row = (id: string, anonymous: boolean, answers: Record<string, number>) => ({ ...reviewRows[0], athlete_id: id, anonymous, answers });
    // Three without a name are hidden, so the question only they answered must not show either.
    const hidden = [row('n1', false, {}), row('x1', true, { gone: 0 }), row('x2', true, {}), row('x3', true, {})];
    let out = await summariesBetween(fakeDb(hidden, undefined, { session_review_questions: [gone], athletes: [{ id: 'n1', name: 'Dana' }] }).db as never, TUE, TUE, TUE);
    expect(out.sessions[0].questions.map((q) => q.id)).toEqual([]);
    expect(out.sessions[0].answered).toBe(1);
    // A fourth brings them in, and the question with them.
    out = await summariesBetween(fakeDb([...hidden, row('x4', true, {})], undefined, { session_review_questions: [gone], athletes: [{ id: 'n1', name: 'Dana' }] }).db as never, TUE, TUE, TUE);
    expect(out.sessions[0].questions.map((q) => q.id)).toEqual(['gone']);
    expect(out.sessions[0].answered).toBe(5);
  });

  it('counts as asked only those the switch is on for', async () => {
    const { summariesBetween } = await import('@/lib/session-review/server');
    presence.marks = { a1: { present: true }, a2: { present: true } };
    const runner = (id: string, group: string) => ({ id, name: id, status: 'active', approved: true, group_id: group, role: 'runner', extra_roles: [], is_academy: false });
    const { db } = fakeDb([], undefined, {
      athletes: [runner('a1', 'g1'), runner('a2', 'g2')],
      feature_enablements: [{ feature: 'session_review', scope_type: 'squad', scope_id: 'g1', enabled: true }],
    });
    const out = await summariesBetween(db as never, TUE, TUE, TUE);
    expect(out.sessions[0].participants).toBe(1);
    presence.marks = {};
  });
});
