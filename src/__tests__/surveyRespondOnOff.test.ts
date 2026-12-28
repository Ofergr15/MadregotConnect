import { beforeEach, describe, expect, it, vi } from 'vitest';

/** POST /api/surveys/[id]/respond with `on`: a tap sent again after a lost reply is not a second tap. */

let mine: number[] = [];
let multi = true;
let writes: string[] = [];
let insertError: { code: string; message: string } | null = null;

const db = {
  from: (table: string) => {
    let kind = 'select';
    let options: number[] = [];
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      delete: () => { kind = 'delete'; return b; },
      in: (_c: string, xs: number[]) => { options = xs; return b; },
      insert: (rows: Array<{ option_index: number }>) => { kind = 'insert'; options = rows.map((r) => r.option_index); return b; },
      maybeSingle: async () => ({ data: { id: 's1', options_he: ['a', 'b', 'c'], closes_at: null, multi_answer: multi, audience_type: 'all', audience_id: null }, error: null }),
      then: (ok: (v: unknown) => unknown) => {
        if (table !== 'survey_responses' || kind === 'select') return Promise.resolve({ data: mine.map((i) => ({ option_index: i })), error: null }).then(ok);
        writes.push(`${kind} ${options.join()}`);
        if (kind === 'insert' && insertError) return Promise.resolve({ data: null, error: insertError }).then(ok);
        mine = kind === 'delete' ? mine.filter((x) => !options.includes(x)) : [...mine, ...options];
        return Promise.resolve({ data: null, error: null }).then(ok);
      },
    };
    return b;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me' } }),
  mayActFor: () => true,
}));

const { POST } = await import('@/app/api/surveys/[id]/respond/route');
const tap = async (optionIndex: number, extra: Record<string, unknown> = {}) => {
  const res = await POST(
    new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'me', optionIndex, ...extra }) }),
    { params: Promise.resolve({ id: 's1' }) },
  );
  return { status: res.status, answers: (await res.json()).answers };
};

beforeEach(() => { mine = []; multi = true; writes = []; insertError = null; });

describe('a survey with several answers', () => {
  it('on: the second try leaves the answer and writes nothing', async () => {
    mine = [2];
    expect(await tap(0, { on: true })).toEqual({ status: 200, answers: [0, 2] });
    expect((await tap(0, { on: true })).answers.sort()).toEqual([0, 2]);
    expect(writes).toEqual(['insert 0']);
  });

  it('off: the second try does not bring it back', async () => {
    mine = [0, 2];
    expect((await tap(0, { on: false })).answers).toEqual([2]);
    expect((await tap(0, { on: false })).answers).toEqual([2]);
    expect(writes).toEqual(['delete 0']);
  });

  it('both tries at the same instant: the one that came second is fine too', async () => {
    insertError = { code: '23505', message: 'duplicate key' };
    expect(await tap(0, { on: true })).toEqual({ status: 200, answers: [0] });
    insertError = { code: '57014', message: 'timeout' };
    expect((await tap(0, { on: true })).status).toBe(500);
  });

  it.each([{}, { on: null }, { on: 'true' }, { on: 1 }])('without a true or false (%j) every tap turns it over, as before', async (extra) => {
    expect((await tap(0, extra)).answers).toEqual([0]);
    expect((await tap(0, extra)).answers).toEqual([]);
    insertError = { code: '23505', message: 'duplicate key' };
    expect((await tap(0, extra)).status).toBe(500);
  });
});

it('one answer: `on` says nothing, the tap replaces', async () => {
  multi = false;
  mine = [1];
  expect((await tap(2, { on: false })).answers).toEqual([2]);
  expect((await tap(2, { on: false })).answers).toEqual([2]);
  expect(writes).toEqual(['delete 1', 'insert 2']);
});
