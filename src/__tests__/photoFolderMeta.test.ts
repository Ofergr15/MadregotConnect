import { beforeEach, describe, expect, it, vi } from 'vitest';

const update = vi.fn();
const refresh = vi.fn();
let drive: { files: { update: typeof update } } | null;

vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => drive }));
vi.mock('@/lib/photos/drive-browse', () => ({ refreshLibraryFolders: (...a: unknown[]) => refresh(...a) }));

import { setFolderMeta } from '@/lib/photos/folder-meta';

const ID = 'abcDEF1234_-xyz';

beforeEach(() => {
  update.mockReset().mockResolvedValue({});
  refresh.mockReset().mockResolvedValue(undefined);
  drive = { files: { update } };
});

const props = () => update.mock.calls[0][0].requestBody.appProperties as Record<string, string | null>;

describe('setFolderMeta', () => {
  it('throws when Drive is not configured', async () => {
    drive = null;
    await expect(setFolderMeta(ID, { pinned: true })).rejects.toThrow('Drive not configured');
  });

  it('rejects a malformed folder id before any Drive call', async () => {
    await expect(setFolderMeta('short', { pinned: true })).rejects.toThrow('bad folder id');
    await expect(setFolderMeta('has space in it!', { pinned: true })).rejects.toThrow('bad folder id');
    expect(update).not.toHaveBeenCalled();
  });

  it('does nothing for an empty or unknown patch', async () => {
    await setFolderMeta(ID, {});
    await setFolderMeta(ID, { kind: 'bogus' as never });
    expect(update).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('writes a known kind, pin flag and trimmed, capped title', async () => {
    await setFolderMeta(ID, { kind: 'race', pinned: false, title: `  ${'x'.repeat(80)}  ` });
    expect(props()).toEqual({ madregotType: 'race', madregotPinned: '0', madregotTitle: 'x'.repeat(60) });
    expect(update.mock.calls[0][0]).toMatchObject({ fileId: ID, supportsAllDrives: true });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('clears the title and tags with null so Drive removes the key', async () => {
    await setFolderMeta(ID, { title: '   ', tags: [] });
    expect(props()).toEqual({ madregotTitle: null, madregotTags: null });
  });

  it('stores tags joined with | and drops separators typed inside a tag', async () => {
    await setFolderMeta(ID, { tags: ['a|b', 'c', 'c'] });
    expect(props().madregotTags).toBe('a b|c');
  });

  it('accepts a well-formed cover id, nulls a bad or missing one', async () => {
    await setFolderMeta(ID, { cover: 'photoId_12345' });
    expect(props().madregotCover).toBe('photoId_12345');
    update.mockClear();
    await setFolderMeta(ID, { cover: 'not valid!' });
    expect(props().madregotCover).toBeNull();
    update.mockClear();
    await setFolderMeta(ID, { cover: null });
    expect(props().madregotCover).toBeNull();
  });

  it('a failed listing refresh never fails the edit', async () => {
    refresh.mockRejectedValue(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(setFolderMeta(ID, { pinned: true })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
