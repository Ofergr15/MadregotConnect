import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Manager hub, "נרשמו" (pipeline.registered): candidates still in the funnel. Archived candidates
 * (migration 110 `archived_at`) were counted too, so the number never matched the funnel list,
 * which hides archived ones by default (14.12 report).
 */

type Row = Record<string, unknown>;
let candidates: Row[] = [];
let archivedColumnMissing = false;

function query(table: string) {
  const isNull: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = new Proxy({}, {
    get(_t, k: string) {
      if (k === 'then') {
        return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
          let out: { data: unknown; error: unknown } = { data: [], error: null };
          if (table === 'academy_candidates') {
            out = archivedColumnMissing && isNull.includes('archived_at')
              ? { data: null, error: { code: '42703', message: 'column academy_candidates.archived_at does not exist' } }
              : { data: candidates.filter((r) => isNull.every((c) => r[c] == null)), error: null };
          } else if (table === 'athletes') {
            out = { data: [], error: null };
          }
          return Promise.resolve(out).then(res, rej);
        };
      }
      if (k === 'maybeSingle' || k === 'single') return () => Promise.resolve({ data: null, error: null });
      if (k === 'is') return (col: string, v: unknown) => { if (v === null) isNull.push(col); return q; };
      return () => q;
    },
  });
  return q;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => query(t) }) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsByTrainee: async () => new Map() }));

const { readHub } = await import('@/lib/academy/hub-server');
const manager = () => readHub({ view: 'manager', views: ['manager'], callerId: 'm1', scope: null, now: new Date('2026-12-14T08:00:00Z') });

beforeEach(() => {
  archivedColumnMissing = false;
  candidates = [
    { id: 'c1', accepted_at: null, archived_at: null },
    { id: 'c2', accepted_at: null, archived_at: null },
    { id: 'c3', accepted_at: null, archived_at: '2026-11-02T10:00:00Z' },   // "said no in November"
    { id: 'c4', accepted_at: '2026-12-01T10:00:00Z', archived_at: null },  // joined
  ];
});

describe('academy hub: "נרשמו" leaves archived candidates out', () => {
  it('counts only candidates neither accepted nor archived', async () => {
    expect((await manager()).pipeline?.registered).toBe(2);
  });

  it('archiving one more lowers the count (it used to only grow)', async () => {
    candidates[0].archived_at = '2026-12-13T10:00:00Z';
    expect((await manager()).pipeline?.registered).toBe(1);
  });

  it('archived_at missing (read error): falls back to the old not-accepted count, no error', async () => {
    archivedColumnMissing = true;
    expect((await manager()).pipeline?.registered).toBe(3);
  });
});
