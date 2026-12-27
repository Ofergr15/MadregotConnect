import { beforeEach, describe, expect, it, vi } from 'vitest';

const revalidate = vi.fn();
const record = vi.fn(async () => {});
const library = vi.fn(async () => {});
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => revalidate() }));
vi.mock('@/lib/plans/normalize-plan', () => ({ normalizeParsedWorkouts: (p: unknown) => ({ normalized: p }) }));
vi.mock('@/lib/plan-builder/server', () => ({ recordLegacyPlanWrite: (...a: unknown[]) => (record as any)(...a) }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: (...a: unknown[]) => (library as any)(...a) }));

import { saveWeekPlanRow } from '@/lib/plans/save-week';

interface Opts { existing?: { id: string } | null; existingError?: unknown; writeError?: unknown }

function fakeDb(o: Opts = {}) {
  const calls = { eq: [] as Array<[string, unknown]>, is: [] as Array<[string, unknown]>, update: undefined as unknown, insert: undefined as unknown, updateId: undefined as unknown };
  const lookup: any = {
    select: () => lookup,
    eq: (c: string, v: unknown) => { calls.eq.push([c, v]); return lookup; },
    is: (c: string, v: unknown) => { calls.is.push([c, v]); return lookup; },
    maybeSingle: async () => ({ data: o.existing ?? null, error: o.existingError ?? null }),
    order: async () => ({ data: o.existing ? [o.existing] : [], error: o.existingError ?? null }), // a trainee's rows
  };
  const write = (row: unknown) => ({
    eq: (_c: string, v: unknown) => { calls.updateId = v; return write(row); },
    select: () => ({ single: async () => (o.writeError ? { data: null, error: o.writeError } : { data: { id: 'plan-1', ...(row as object) }, error: null }) }),
  });
  const db: any = {
    from: () => ({
      select: lookup.select,
      update: (row: unknown) => { calls.update = row; return write(row); },
      insert: (row: unknown) => { calls.insert = row; return write(row); },
    }),
  };
  return { db, calls };
}

const base = { weekStart: '2026-12-13', parsed: [{ n: 1 }], status: 'sent', by: 'coach@example.test', kind: 'pwa' };

beforeEach(() => { revalidate.mockClear(); record.mockClear(); library.mockClear(); });

describe('saveWeekPlanRow', () => {
  it('inserts a club week when none exists, scoped to athlete_id IS NULL', async () => {
    const { db, calls } = fakeDb();
    const r = await saveWeekPlanRow(db, { ...base, originalInput: 'raw' });
    expect(r.existed).toBe(false);
    expect(r.error).toBeNull();
    expect(calls.is).toEqual([['athlete_id', null]]);
    expect(calls.insert).toMatchObject({ week_start_date: '2026-12-13', status: 'sent', original_input: 'raw', parsed_workouts: { normalized: [{ n: 1 }] } });
    expect(calls.insert).not.toHaveProperty('athlete_id');
  });

  it('updates the existing row by id and flags existed', async () => {
    const { db, calls } = fakeDb({ existing: { id: 'row-9' } });
    const r = await saveWeekPlanRow(db, base);
    expect(r.existed).toBe(true);
    expect(calls.update).toBeDefined();
    expect(calls.insert).toBeUndefined();
    expect(calls.updateId).toBe('row-9');
  });

  it('scopes a trainee week by athlete_id and writes the column', async () => {
    const { db, calls } = fakeDb();
    await saveWeekPlanRow(db, { ...base, athleteId: 'ath-1' });
    expect(calls.eq).toContainEqual(['athlete_id', 'ath-1']);
    expect(calls.is).toEqual([]);
    expect(calls.insert).toMatchObject({ athlete_id: 'ath-1' });
  });

  it('leaves original_input alone when undefined, nulls an empty string', async () => {
    const a = fakeDb();
    await saveWeekPlanRow(a.db, base);
    expect(a.calls.insert).not.toHaveProperty('original_input');
    const b = fakeDb();
    await saveWeekPlanRow(b.db, { ...base, originalInput: '' });
    expect(b.calls.insert).toMatchObject({ original_input: null });
  });

  it('inserts instead of updating when the existence lookup errors', async () => {
    const { db, calls } = fakeDb({ existing: { id: 'row-9' }, existingError: new Error('boom') });
    await saveWeekPlanRow(db, base);
    expect(calls.insert).toBeDefined();
    expect(calls.update).toBeUndefined();
  });

  it('runs revalidate, version record and library save in order on success', async () => {
    const { db } = fakeDb();
    const r = await saveWeekPlanRow(db, base);
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(db, expect.objectContaining({ weekStart: '2026-12-13', athleteId: null, planId: 'plan-1', by: 'coach@example.test', kind: 'pwa' }));
    expect(library).toHaveBeenCalledWith(db, { planId: 'plan-1', parsed: { normalized: [{ n: 1 }] }, by: 'coach@example.test', personal: false });
    expect(r.data).toMatchObject({ id: 'plan-1' });
  });

  it('does nothing after a failed write', async () => {
    const { db } = fakeDb({ writeError: { message: 'nope' } });
    const r = await saveWeekPlanRow(db, base);
    expect(r.data).toBeNull();
    expect(r.error).toEqual({ message: 'nope' });
    expect(revalidate).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(library).not.toHaveBeenCalled();
  });
});
