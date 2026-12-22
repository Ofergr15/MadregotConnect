/**
 * managerBoard seat list (role sweep M12): an academy coach counts whether academy_coach is the
 * primary role or sits in extra_roles; an account with no seat role never appears.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const trainees = new Map<string, string[]>();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/push', () => ({ notifyAthletes: vi.fn() }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: vi.fn(async () => true) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ traineeIdsOfCoach: async (_db: unknown, id: string) => trainees.get(id) ?? [] }));

const { managerBoard } = await import('@/lib/academy/week-moments-server');

type Row = { id: string; name: string; role: string | null; extra_roles: string[] };
const people: Row[] = [
  { id: 'c-primary', name: 'Coach Primary', role: 'academy_coach', extra_roles: [] },
  { id: 'c-extra', name: 'Coach Extra', role: 'runner', extra_roles: ['academy_coach'] },
  { id: 'runner', name: 'Plain Runner', role: 'runner', extra_roles: [] },
];

/** A thenable PostgREST stand-in: athletes honours .in('id', ...); the seat filter is left to the code. */
function fakeDb(opts: { noExtraRoles?: boolean } = {}) {
  return {
    from(table: string) {
      let cols = ''; let ids: string[] | null = null; let roleIn: string[] | null = null;
      const q = {
        select(c: string) { cols = c; return q; },
        or() { return q; }, eq() { return q; },
        in(col: string, v: string[]) { if (col === 'id') ids = v; if (col === 'role') roleIn = v; return q; },
        then(res: (v: unknown) => unknown) {
          if (table !== 'athletes') return Promise.resolve({ data: [], error: null }).then(res);
          if (opts.noExtraRoles && cols.includes('extra_roles')) return Promise.resolve({ data: null, error: { code: '42703' } }).then(res);
          const rows = people
            .filter((p) => !ids || ids.includes(p.id))
            .filter((p) => !roleIn || roleIn.includes(p.role ?? ''))
            .map((p) => (opts.noExtraRoles ? { id: p.id, name: p.name, role: p.role } : p));
          return Promise.resolve({ data: rows, error: null }).then(res);
        },
      };
      return q;
    },
  } as never;
}

const names = (b: { coaches: Array<{ name: string }> }) => b.coaches.map((c) => c.name).sort();

describe('managerBoard seats', () => {
  beforeEach(() => {
    trainees.clear();
    for (const p of people) trainees.set(p.id, ['t-' + p.id]);
  });

  it('lists a coach whose primary role is academy_coach', async () => {
    expect(names(await managerBoard(fakeDb(), '2026-12-13', '2026-12-16T10:00:00Z'))).toContain('Coach Primary');
  });

  it('lists a coach who holds academy_coach only in extra_roles', async () => {
    expect(names(await managerBoard(fakeDb(), '2026-12-13', '2026-12-16T10:00:00Z'))).toContain('Coach Extra');
  });

  it('never lists an account with no seat role, even one with a trainee', async () => {
    expect(names(await managerBoard(fakeDb(), '2026-12-13', '2026-12-16T10:00:00Z'))).toEqual(['Coach Extra', 'Coach Primary']);
  });

  it('still needs at least one trainee', async () => {
    trainees.set('c-extra', []);
    expect(names(await managerBoard(fakeDb(), '2026-12-13', '2026-12-16T10:00:00Z'))).toEqual(['Coach Primary']);
  });

  it('falls back to the primary role on a database without extra_roles', async () => {
    expect(names(await managerBoard(fakeDb({ noExtraRoles: true }), '2026-12-13', '2026-12-16T10:00:00Z'))).toEqual(['Coach Primary']);
  });
});
