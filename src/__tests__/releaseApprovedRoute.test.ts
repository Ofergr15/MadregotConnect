import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** GET /api/release/approved — the commit the owner approved for the next release, or null. */

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/release/approved/route');

beforeEach(() => {
  db = createMemoryDb({ schema: { release_approvals: ['id', 'sha', 'note_ids', 'approved_at', 'shipped_at'] } });
});

describe('GET /api/release/approved', () => {
  it('answers sha: null when nothing is approved', async () => {
    const res = await GET();
    expect(await res.json()).toEqual({ sha: null });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('answers the newest approval that has not shipped', async () => {
    db.tables.release_approvals.push(
      { id: 1, sha: 'aaa111', note_ids: [], approved_at: '2026-12-01T00:00:00Z', shipped_at: '2026-12-01T20:00:00Z' },
      { id: 2, sha: 'bbb222', note_ids: [], approved_at: '2026-12-02T00:00:00Z', shipped_at: null },
      { id: 3, sha: 'ccc333', note_ids: [], approved_at: '2026-12-03T00:00:00Z', shipped_at: null },
    );
    expect(await (await GET()).json()).toEqual({ sha: 'ccc333' });
  });

  it('ignores approvals that already shipped', async () => {
    db.tables.release_approvals.push(
      { id: 1, sha: 'aaa111', note_ids: [], approved_at: '2026-12-01T00:00:00Z', shipped_at: '2026-12-01T20:00:00Z' },
    );
    expect(await (await GET()).json()).toEqual({ sha: null });
  });

  it('answers sha: null, not an error, when the table is missing', async () => {
    delete (db.tables as any).release_approvals;
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sha: null });
  });
});
