// POST /api/program-weeks took week_start_date through `new Date(x + 'T00:00:00')` and only
// rejected an Invalid Date. JS rolls an impossible day forward ("2026-02-30" is 2 March),
// so the PDFs were uploaded — and the program week upserted — under the week of 1 March.
import { describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

const upserts: Array<Record<string, unknown>> = [];
const from = vi.fn(() => {
  const b: Record<string, unknown> = {};
  b.upsert = (row: Record<string, unknown>) => { upserts.push(row); return b; };
  b.select = () => b;
  b.order = async () => ({ data: [{ id: 'pw1', week_number: 9, week_start_date: '2026-03-01', training_pdf_url: 'https://x.supabase.co/storage/v1/object/public/program-plans/2026-03-01/training.pdf', nutrition_pdf_url: null }], error: null });
  b.single = async () => ({ data: upserts.at(-1), error: null });
  return b;
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from, storage: { from: () => ({}) } }) }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, athleteId: 's1', name: 'Staff' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/cache/shared', () => ({ sharedCache: (fn: unknown) => fn, invalidateShared: () => undefined, SHARED_TAGS: { programWeeks: 'pw' } }));
vi.mock('@/lib/week-setup/server', () => ({ logWeek: async () => undefined }));

const post = async (date: string) => {
  const { POST } = await import('@/app/api/program-weeks/route');
  const form = new FormData();
  form.set('week_number', '9');
  form.set('week_start_date', date);
  return POST(new Request('http://x/api/program-weeks', { method: 'POST', body: form }) as never);
};

describe('POST /api/program-weeks', () => {
  it.each(['2026-02-30', '2026-04-31', '2026-02-29'])('%s is a 400 and writes nothing', async (d) => {
    expect((await post(d)).status).toBe(400);
    expect(upserts).toEqual([]);
  });
  it('a real day still snaps to its Sunday', async () => {
    expect((await post('2026-03-04')).status).toBe(201);
    expect(upserts.at(-1)?.week_start_date).toBe('2026-03-01');
  });
  it('GET answers the iOS program-weeks contract', async () => {
    const { GET } = await import('@/app/api/program-weeks/route');
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expectIosContract('program-weeks', body);
  });
});
