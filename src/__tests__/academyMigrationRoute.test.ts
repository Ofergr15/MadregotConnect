// GET /api/academy/migration: who may read it, what it answers, and what it says in the log when it fails. Synthetic data.
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ denied: null as Response | null, board: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/academy/pairing-server', () => ({ requireAcademyManager: async () => ({ denied: h.denied }) }));
vi.mock('@/lib/academy/migration-server', () => ({ loadMigrationBoard: h.board }));
import { GET } from '@/app/api/academy/migration/route';

const get = () => GET(new Request('http://x/api/academy/migration'));
beforeEach(() => { h.denied = null; h.board.mockReset().mockResolvedValue([]); });

it('a manager gets the board, the counts and the day', async () => {
  const r = await get();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ rows: [], summary: expect.any(Object), today: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
});
it('anybody else is refused, and nothing is read', async () => {
  h.denied = new Response('{}', { status: 403 });
  expect((await get()).status).toBe(403);
  expect(h.board).not.toHaveBeenCalled();
});
it('a failed read: 500, and the log has the code only', async () => {
  const line = vi.spyOn(console, 'error').mockImplementation(() => {});
  h.board.mockRejectedValue({ code: '57014', message: 'person@example.test' });
  const r = await get();
  expect([r.status, await r.json()]).toEqual([500, { error: 'Failed to load' }]);
  expect(line.mock.calls).toEqual([['GET /api/academy/migration error:', '57014']]);
});
