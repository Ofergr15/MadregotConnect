import { beforeEach, describe, expect, it, vi } from 'vitest';

/** G-04 + F-12: a failed read must not look like "nobody is waiting". */
let error: { message: string } | null = null;
let rows: Record<string, unknown>[] = [];
const builder = () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b: any = { select: () => b, eq: () => b, order: () => b, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(ok) };
  return b;
};
const db = { from: builder };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/academy/pairing-server', () => ({ requireAcademyManager: async () => ({ denied: null }) }));

const { GET } = await import('@/app/api/academy/registrations/route');
const list = (q = '') => GET(new Request(`http://x/api/academy/registrations${q}`));

beforeEach(() => { error = null; rows = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('academy reads that fail', () => {
  it('applicants: a failed read is an error, not an empty list', async () => {
    error = { message: 'timeout' };
    for (const q of ['', '?all=1']) {
      const res = await list(q);
      expect(res.status).toBe(500);
      expect(await res.json()).not.toHaveProperty('registrations');
    }
  });

  it('applicants: really nobody is still an empty list', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ registrations: [] });
  });
});
