import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyRequest = vi.fn();
const listRunFolders = vi.fn();
let rows: unknown[] | null = [];

vi.mock('@/lib/auth/verify', () => ({
  verifyRequest: (...a: unknown[]) => verifyRequest(...a),
  isStaff: (role: string) => role === 'admin' || role === 'coach',
}));
vi.mock('@/lib/google-drive/client', () => ({ listRunFolders: (...a: unknown[]) => listRunFolders(...a) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({ select: () => ({ not: async () => ({ data: rows }) }) }),
  }),
}));

import { GET } from '@/app/api/photos/drive-dates/route';

const call = () => GET(new Request('http://localhost/api/photos/drive-dates') as never);

beforeEach(() => {
  verifyRequest.mockReset();
  listRunFolders.mockReset();
  verifyRequest.mockResolvedValue({ role: 'coach' });
  listRunFolders.mockResolvedValue([{ id: 'f1', name: 'A' }, { id: 'f2', name: 'B' }]);
  rows = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/photos/drive-dates', () => {
  it('401 without a session, 403 for a runner, and Drive is never listed', async () => {
    verifyRequest.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    verifyRequest.mockResolvedValue({ role: 'runner' });
    expect((await call()).status).toBe(403);
    expect(listRunFolders).not.toHaveBeenCalled();
  });

  it('counts imported and unprocessed photos per folder', async () => {
    rows = [
      { drive_folder_id: 'f1', processed_at: '2026-01-01' },
      { drive_folder_id: 'f1', processed_at: null },
      { drive_folder_id: 'f1', processed_at: null },
    ];
    const body = await (await call()).json();
    expect(body.folders).toEqual([
      { id: 'f1', name: 'A', imported: true, importedCount: 3, unprocessedCount: 2 },
      { id: 'f2', name: 'B', imported: false, importedCount: 0, unprocessedCount: 0 },
    ]);
  });

  it('treats a null photo read as nothing imported', async () => {
    rows = null;
    const body = await (await call()).json();
    expect(body.folders.every((f: { imported: boolean }) => !f.imported)).toBe(true);
  });

  it('500 when Drive fails', async () => {
    listRunFolders.mockRejectedValue(new Error('drive down'));
    expect((await call()).status).toBe(500);
  });
});
