import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));

import { err, parseGroup, targetWeek, saveSuggestion } from '../week-suggestion-server';

const ID = '3f2a9c1e-5b7d-4e8a-9c0b-1a2b3c4d5e6f';
const ROW = { id: ID, group_number: 2, week_start: '2026-12-27', workouts: [], basis: {}, status: 'draft' };

/** A db whose select chain resolves `selected` and whose update chain resolves `updated`. */
function fakeDb(selected: { data: unknown; error: unknown }, updated: { data: unknown; error: unknown } = { data: ROW, error: null }) {
  const update = vi.fn();
  const chain = (result: { data: unknown; error: unknown }) => {
    const c: any = {};
    for (const m of ['select', 'eq']) c[m] = vi.fn(() => c);
    c.maybeSingle = vi.fn(async () => result);
    return c;
  };
  return {
    update,
    from: vi.fn(() => ({
      select: vi.fn(() => chain(selected)),
      update: vi.fn((patch: unknown) => { update(patch); return chain(updated); }),
    })),
  };
}

const gate = (db: unknown) => ({ denied: null, caller: { athleteId: 'coach-1' }, db }) as any;
const body = { workouts: [{ dayOfWeek: 1, workoutName: 'Easy 8 km', steps: [] }] };

describe('parseGroup', () => {
  it('accepts 1, 2 and 3 only', () => {
    expect(parseGroup('1')).toBe(1);
    expect(parseGroup('3')).toBe(3);
    for (const bad of [null, '', '0', '4', '1.5', 'abc', '-1']) expect(parseGroup(bad)).toBeNull();
  });
});

describe('targetWeek', () => {
  it('is the plan week (Sunday) after the one containing the date', () => {
    // Thu 2026-12-17 sits in the plan week starting Sun 2026-12-13.
    expect(targetWeek('2026-12-17')).toBe('2026-12-20');
    // A Sunday is its own week's start, so the target is the following Sunday.
    expect(targetWeek('2026-12-20')).toBe('2026-12-27');
  });
});

describe('err', () => {
  it('carries the code and defaults the message to it', async () => {
    const r = err(409, 'not_draft');
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'not_draft', code: 'not_draft' });
    expect(await err(400, 'bad_request', 'nope').json()).toEqual({ error: 'nope', code: 'bad_request' });
  });
});

describe('saveSuggestion', () => {
  it('404s a malformed id before touching the db', async () => {
    const db = fakeDb({ data: ROW, error: null });
    const r = await saveSuggestion(gate(db), 'not-a-uuid', body);
    expect(r.status).toBe(404);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('400s a bad body before touching the db', async () => {
    const db = fakeDb({ data: ROW, error: null });
    for (const bad of [null, {}, { workouts: 'x' }, { workouts: [{ dayOfWeek: 9, workoutName: 'x' }] }, { workouts: [{ dayOfWeek: 1 }] }]) {
      const r = await saveSuggestion(gate(db), ID, bad);
      expect(r.status).toBe(400);
    }
    expect(db.from).not.toHaveBeenCalled();
  });

  it('answers 503 while the table is missing', async () => {
    const db = fakeDb({ data: null, error: { code: '42P01', message: 'relation "week_suggestions" does not exist' } });
    expect((await saveSuggestion(gate(db), ID, body)).status).toBe(503);
  });

  it('404s an unknown suggestion and 409s one already approved', async () => {
    expect((await saveSuggestion(gate(fakeDb({ data: null, error: null })), ID, body)).status).toBe(404);
    const approved = fakeDb({ data: { ...ROW, status: 'approved' }, error: null });
    const r = await saveSuggestion(gate(approved), ID, body);
    expect(r.status).toBe(409);
    expect(approved.update).not.toHaveBeenCalled();
  });

  it('409s when the draft was approved between the read and the write', async () => {
    const db = fakeDb({ data: ROW, error: null }, { data: null, error: null });
    expect((await saveSuggestion(gate(db), ID, body)).status).toBe(409);
  });

  it('stores the workouts and the editor, and returns the suggestion', async () => {
    const saved = { ...ROW, workouts: body.workouts };
    const db = fakeDb({ data: ROW, error: null }, { data: saved, error: null });
    const r = await saveSuggestion(gate(db), ID, body);
    expect(r.status).toBe(200);
    expect(db.update).toHaveBeenCalledWith(expect.objectContaining({ workouts: body.workouts, updated_by: 'coach-1' }));
    const json = await r.json();
    expect(json.suggestion).toMatchObject({ id: ID, group: 2, weekStart: '2026-12-27' });
    expect(json.suggestion.workouts).toEqual(body.workouts);
  });
});
