import { describe, it, expect } from 'vitest';
import { maintenanceBlocks } from '@/lib/maintenance-rule';
import { planCoachFor } from '@/lib/plans/plan-coach';

describe('maintenanceBlocks', () => {
  const on = { on: true, allow: ['a1', 'ok@example.test'] };

  it('never blocks while maintenance is off', () => {
    expect(maintenanceBlocks({}, { on: false, allow: [] })).toBe(false);
  });

  it('blocks a caller with no identity while on', () => {
    expect(maintenanceBlocks({}, on)).toBe(true);
    expect(maintenanceBlocks({ email: '  ', athleteId: null }, on)).toBe(true);
  });

  it('lets through any one matching handle, case-insensitively', () => {
    expect(maintenanceBlocks({ athleteId: 'A1' }, on)).toBe(false);
    expect(maintenanceBlocks({ email: 'strava_1@strava.madregot.local', athleteEmail: ' OK@Example.test ' }, on)).toBe(false);
  });

  it('blocks when no handle is on the allowlist', () => {
    expect(maintenanceBlocks({ email: 'x@example.test', athleteId: 'zz' }, on)).toBe(true);
  });
});

type Result = { data: unknown; error: unknown };
function fakeDb(byTable: Record<string, Result | 'throw'>) {
  return {
    from(table: string) {
      const r = byTable[table];
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      for (const m of ['select', 'eq', 'order', 'limit']) chain[m] = self;
      const settle = () => {
        if (r === 'throw') throw new Error('boom');
        return Promise.resolve(r ?? { data: null, error: null });
      };
      chain.maybeSingle = settle;
      chain.then = (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
        try { return (settle() as Promise<Result>).then(res, rej); } catch (e) { return Promise.reject(e).then(res, rej); }
      };
      return chain;
    },
  } as never;
}

describe('planCoachFor', () => {
  const version = { data: [{ published_by: 'c1', created_by: 'c2' }], error: null };

  it('returns null without a plan id', async () => {
    expect(await planCoachFor(fakeDb({}), null)).toBeNull();
    expect(await planCoachFor(fakeDb({}), undefined)).toBeNull();
  });

  it('names a staff author', async () => {
    const db = fakeDb({
      weekly_plan_versions: version,
      athletes: { data: { id: 'c1', name: ' Test Coach ', role: 'coach', extra_roles: [] }, error: null },
    });
    expect(await planCoachFor(db, 'p1')).toEqual({ id: 'c1', name: 'Test Coach' });
  });

  it('does not name a non-staff author', async () => {
    const db = fakeDb({
      weekly_plan_versions: version,
      athletes: { data: { id: 'c1', name: 'Runner', role: 'runner', extra_roles: [] }, error: null },
    });
    expect(await planCoachFor(db, 'p1')).toBeNull();
  });

  it('falls back to created_by when nothing was published_by', async () => {
    const db = fakeDb({
      weekly_plan_versions: { data: [{ published_by: null, created_by: 'c2' }], error: null },
      athletes: { data: { id: 'c2', name: 'Other Coach', role: 'admin' }, error: null },
    });
    expect(await planCoachFor(db, 'p1')).toEqual({ id: 'c2', name: 'Other Coach' });
  });

  it('returns null on no version, a blank name, an error or a throw', async () => {
    expect(await planCoachFor(fakeDb({ weekly_plan_versions: { data: [], error: null } }), 'p')).toBeNull();
    expect(await planCoachFor(fakeDb({ weekly_plan_versions: { data: null, error: { message: 'x' } } }), 'p')).toBeNull();
    expect(await planCoachFor(fakeDb({
      weekly_plan_versions: version,
      athletes: { data: { id: 'c1', name: '   ', role: 'coach' }, error: null },
    }), 'p')).toBeNull();
    expect(await planCoachFor(fakeDb({ weekly_plan_versions: 'throw' }), 'p')).toBeNull();
  });
});
