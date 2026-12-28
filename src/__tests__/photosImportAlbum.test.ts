// 27.12: "new photos are up" opens the album that was imported, and only one the gallery shows. Synthetic ids; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({ sent: 3 })));
const folders = vi.hoisted(() => vi.fn());
vi.mock('@/lib/notifications/send', () => ({ sendNotification: sent }));
vi.mock('@/lib/photos/drive-browse', () => ({ listPhotoFolders: folders }));
vi.mock('@/lib/auth/verify', () => ({ verifyRequest: async () => ({ role: 'coach' }), isStaff: () => true }));

const { POST } = await import('@/app/api/photos/notify-import/route');
const ALBUM = 'folder_ABCDEFGHIJ';
const url = async (body: object) => {
  const res = await POST(new Request('http://x/api/photos/notify-import', { method: 'POST', body: JSON.stringify(body) }) as never);
  expect(res.status).toBe(200);
  expect(sent).toHaveBeenCalledTimes(1);
  return (sent.mock.calls[0][2] as { url: string }).url;
};
beforeEach(() => { sent.mockClear(); folders.mockReset(); folders.mockResolvedValue([{ id: ALBUM }]); });

describe('where "new photos are up" leads', () => {
  it('the album that was imported', async () => {
    expect(await url({ date: '2026-12-22', folderId: ALBUM })).toBe(`/dashboard/photos?folder=${ALBUM}`);
  });
  it('the gallery, when the caller names no album (every app and page before this)', async () => {
    expect(await url({ date: '2026-12-22' })).toBe('/dashboard/photos');
    expect(folders).not.toHaveBeenCalled();
  });
  it('the gallery, when the gallery does not show that folder', async () => {
    expect(await url({ date: '2026-12-22', folderId: 'folder_ZZZZZZZZZZ' })).toBe('/dashboard/photos');
  });
  it('the gallery, when its list was not read or Drive is not set up: the message is still sent, once', async () => {
    folders.mockRejectedValue(new Error('timeout'));
    expect(await url({ date: '2026-12-22', folderId: ALBUM })).toBe('/dashboard/photos');
    sent.mockClear(); folders.mockReset(); folders.mockResolvedValue(null);
    expect(await url({ date: '2026-12-22', folderId: ALBUM })).toBe('/dashboard/photos');
  });
});
