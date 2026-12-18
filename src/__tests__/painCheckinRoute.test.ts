import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadPain = vi.fn();
vi.mock('@/app/api/pain-reports/[id]/load', () => ({
  loadPain: (...a: unknown[]) => loadPain(...a),
}));

vi.mock('@/lib/feedback/pain-server', () => ({
  PAIN_SELECT: '*',
  shapePain: (row: Record<string, unknown>) => ({ shaped: row }),
}));

const inserted: Record<string, unknown>[] = [];
const updated: Record<string, unknown>[] = [];
let insertError: { message: string } | null = null;
let updatedRow: Record<string, unknown> | null = null;

const db = {
  from: (table: string) => ({
    insert: (v: Record<string, unknown>) => { inserted.push({ table, ...v }); return Promise.resolve({ error: insertError }); },
    update: (patch: Record<string, unknown>) => {
      updated.push(patch);
      const chain = {
        eq: () => chain,
        select: () => chain,
        single: () => Promise.resolve({ data: updatedRow }),
      };
      return chain;
    },
  }),
};

import { POST } from '@/app/api/pain-reports/[id]/checkin/route';

const ctx = { params: Promise.resolve({ id: 'p-1' }) };
const post = (body: unknown) => POST(new Request('https://example.test/x', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), ctx);
const ok = (over: Record<string, unknown> = {}) =>
  loadPain.mockResolvedValue({ res: null, db, row: { id: 'p-1', status: 'open', severity: 4 }, caller: {}, access: 'owner', ...over });

describe('POST /api/pain-reports/[id]/checkin', () => {
  beforeEach(() => {
    loadPain.mockReset();
    inserted.length = 0;
    updated.length = 0;
    insertError = null;
    updatedRow = null;
  });

  it('passes through the loader refusal', async () => {
    loadPain.mockResolvedValue({ res: new Response(null, { status: 403 }) });
    expect((await post({ trend: 'same' })).status).toBe(403);
    expect(inserted).toEqual([]);
  });

  it('asks the loader for the owner only', async () => {
    ok();
    await post({ trend: 'same' });
    expect(loadPain.mock.calls[0][2]).toBe('owner');
  });

  it('is read-only while viewing as', async () => {
    ok({ caller: { viewingAsBy: 'owner' } });
    expect((await post({ trend: 'same' })).status).toBe(403);
    expect(inserted).toEqual([]);
  });

  it('409s on a closed report', async () => {
    ok({ row: { id: 'p-1', status: 'resolved' } });
    expect((await post({ trend: 'same' })).status).toBe(409);
    expect(inserted).toEqual([]);
  });

  it('400s on an unknown trend or an unparsable body', async () => {
    ok();
    expect((await post({ trend: 'sideways' })).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect(inserted).toEqual([]);
  });

  it.each([0, 11, 2.5, 'abc'])('400s on severity %s', async (severity) => {
    ok();
    expect((await post({ trend: 'worse', severity })).status).toBe(400);
    expect(inserted).toEqual([]);
  });

  it('records a trend without severity and changes nothing else', async () => {
    ok();
    const res = await post({ trend: 'better' });
    expect(res.status).toBe(200);
    expect(inserted).toEqual([{ table: 'pain_checkins', report_id: 'p-1', trend: 'better', severity: null }]);
    expect(updated).toEqual([]);
    expect(await res.json()).toEqual({ report: { shaped: { id: 'p-1', status: 'open', severity: 4 } } });
  });

  it('updates severity when one is sent', async () => {
    ok();
    updatedRow = { id: 'p-1', status: 'open', severity: 7 };
    const res = await post({ trend: 'worse', severity: 7 });
    expect(updated).toEqual([{ severity: 7 }]);
    expect(await res.json()).toEqual({ report: { shaped: updatedRow } });
  });

  it('"gone" resolves the report as the runner', async () => {
    ok();
    updatedRow = { id: 'p-1', status: 'resolved' };
    await post({ trend: 'gone' });
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ status: 'resolved', resolved_by: 'runner' });
    expect(typeof updated[0].resolved_at).toBe('string');
  });

  it('500s when the check-in cannot be saved, without touching the report', async () => {
    ok();
    insertError = { message: 'boom' };
    expect((await post({ trend: 'gone' })).status).toBe(500);
    expect(updated).toEqual([]);
  });
});
