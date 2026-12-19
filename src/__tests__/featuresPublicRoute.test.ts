import { describe, expect, it, vi, beforeEach } from 'vitest';

/** GET /api/features/public — one query for all public keys, CDN-cacheable, Server-Timing. */

let rows: unknown[] | null = [];
let fail: { code?: string; message: string } | null = null;
interface Call { table: string; columns?: string; inArg?: unknown; eq: Record<string, unknown>; returned: number }
const calls: Call[] = [];

/** Applies the filters the way PostgREST does, so a dropped filter shows up as extra rows. */
function client() {
  return {
    from(table: string) {
      const c: Call = { table, eq: {}, returned: 0 };
      calls.push(c);
      let out = (rows ?? []) as Record<string, unknown>[];
      const q = {
        select: (columns: string) => { c.columns = columns; return q; },
        in: (col: string, v: unknown[]) => { c.inArg = v; out = out.filter((r) => v.includes(r[col])); return q; },
        eq: (col: string, v: unknown) => { c.eq[col] = v; out = out.filter((r) => r[col] === v); return q; },
        then: (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) => {
          c.returned = out.length;
          return Promise.resolve({ data: fail ? null : out, error: fail }).then(ok, no);
        },
      };
      return q;
    },
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));

const { GET } = await import('@/app/api/features/public/route');
const { PUBLIC_FEATURE_KEYS } = await import('@/lib/features/flags');

const club = (feature: string, enabled: boolean) =>
  ({ feature, scope_type: 'club', scope_id: 'club', enabled, set_by: 'x', set_at: 'now' });

beforeEach(() => { rows = []; fail = null; calls.length = 0; });

describe('GET /api/features/public', () => {
  it('reads every public key in one round trip', async () => {
    await GET();
    expect(calls).toHaveLength(1);
    expect(calls[0].inArg).toEqual([...PUBLIC_FEATURE_KEYS]);
  });

  it('reads club rows only, so per-athlete grants do not grow the query', async () => {
    const { CLUB_SCOPE_ID } = await import('@/lib/features/flags');
    rows = PUBLIC_FEATURE_KEYS.flatMap((f) => [
      { ...club(f, true), scope_id: CLUB_SCOPE_ID },
      ...Array.from({ length: 50 }, (_, i) =>
        ({ feature: f, scope_type: 'athlete', scope_id: `a${i}`, enabled: false, set_by: 'x', set_at: 'now' })),
    ]);
    const body = await (await GET()).json();
    expect(calls[0].eq).toEqual({ scope_type: 'club', scope_id: CLUB_SCOPE_ID });
    expect(calls[0].columns).not.toMatch(/set_by|set_at/);
    expect(calls[0].returned).toBe(PUBLIC_FEATURE_KEYS.length);
    for (const k of PUBLIC_FEATURE_KEYS) expect(body.features[k]).toBe(true);
  });

  it('is shareable by the CDN and carries Server-Timing', async () => {
    const r = await GET();
    expect(r.headers.get('cache-control')).toBe('public, s-maxage=60, stale-while-revalidate=300');
    expect(r.headers.get('server-timing')).toMatch(/^db;dur=\d+(\.\d)?, total;dur=\d+(\.\d)?$/);
  });

  it('answers only club rows, every key present, off by default', async () => {
    const { CLUB_SCOPE_ID } = await import('@/lib/features/flags');
    rows = [
      { ...club(PUBLIC_FEATURE_KEYS[0], true), scope_id: CLUB_SCOPE_ID },
      { feature: PUBLIC_FEATURE_KEYS[1], scope_type: 'athlete', scope_id: 'a1', enabled: true, set_by: 'x', set_at: 'now' },
    ];
    const body = await (await GET()).json();
    expect(Object.keys(body.features).sort()).toEqual([...PUBLIC_FEATURE_KEYS].sort());
    expect(body.features[PUBLIC_FEATURE_KEYS[0]]).toBe(true);
    expect(body.features[PUBLIC_FEATURE_KEYS[1]]).toBe(false);
    expect(JSON.stringify(body)).not.toContain('a1');
  });

  it('fails closed on a missing table or an error', async () => {
    fail = { code: '42P01', message: 'relation "feature_enablements" does not exist' };
    const a = await (await GET()).json();
    fail = { message: 'boom' };
    const b = await (await GET()).json();
    for (const body of [a, b]) for (const k of PUBLIC_FEATURE_KEYS) expect(body.features[k]).toBe(false);
  });

  it('Q24-5: the fail-closed answer is never cacheable by the CDN', async () => {
    fail = { message: 'boom' };
    const r = await GET();
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
