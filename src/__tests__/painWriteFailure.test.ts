import { afterEach, expect, it, vi } from 'vitest';

// A write on a pain report that fails: the answer says that it was not saved, and the log only the code. The text of a
// database error can quote the row. Invented data only.

const error = { code: '23514', message: 'Failing row contains (r1, knee, SECRET)', details: 'SECRET', hint: null };
const query: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) };
for (const m of ['select', 'insert', 'update', 'eq', 'single', 'maybeSingle']) query[m] = () => query;
const row = { id: 'r1', athlete_id: 'a1', area: 'knee', side: 'left', severity: 5, status: 'open', seen_at: null };
vi.mock('@/app/api/pain-reports/[id]/load', () => ({
  loadPain: async () => ({ res: null, db: { from: () => query }, row: { ...row }, access: 'owner', caller: { athleteId: 'a1', email: 'a1@example.test' } }),
}));
const notify = vi.fn();
vi.mock('@/lib/push', () => ({ notifyAthlete: notify }));

const { PATCH } = await import('@/app/api/pain-reports/[id]/route');
const checkin = await import('@/app/api/pain-reports/[id]/checkin/route');
const close = await import('@/app/api/pain-reports/[id]/close/route');
const reply = await import('@/app/api/pain-reports/[id]/reply/route');

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ['PATCH', PATCH, { note: 'SECRET' }, 'Failed to update'],
  ['checkin', checkin.POST, { trend: 'worse' }, 'Failed to save'],
  ['close', close.POST, {}, 'Failed to close'],
  ['reply', reply.POST, { text: 'SECRET' }, 'Failed to save'],
] as const)('%s', async (_name, run, body, words) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await run(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'r1' }) });
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: words, code: 'internal' });
  expect(log.mock.calls).toEqual([[expect.stringContaining('failed:'), '23514']]);
  expect(notify).not.toHaveBeenCalled();
});
