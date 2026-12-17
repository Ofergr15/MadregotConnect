import { beforeEach, describe, expect, it, vi } from 'vitest';

const renderVariants = vi.fn();
vi.mock('@/lib/images/variants-server', () => ({ renderVariants: (...a: unknown[]) => renderVariants(...a) }));

import { GALLERY_BUCKET, GALLERY_SIGNED_SECONDS, galleryPath } from '../gallery-uploads';
import { signGalleryPaths, storeGalleryPhoto } from '../gallery-uploads-server';

const variants = [
  { size: 640, body: Buffer.from('a'), width: 640, height: 480 },
  { size: 1080, body: Buffer.from('b'), width: 1080, height: 810 },
];

function fakeDb(opts: { failUploadAt?: number; signed?: { data: unknown; error: { message: string } | null } } = {}) {
  const uploaded: string[] = [];
  const removed: string[][] = [];
  let n = 0;
  const bucket = {
    upload: vi.fn(async (path: string) => {
      const i = n++;
      if (i === opts.failUploadAt) return { error: { message: 'storage down' } };
      uploaded.push(path);
      return { error: null };
    }),
    remove: vi.fn(async (paths: string[]) => { removed.push(paths); return { error: null }; }),
    createSignedUrls: vi.fn(async () => opts.signed ?? { data: [], error: null }),
  };
  const from = vi.fn((b: string) => { expect(b).toBe(GALLERY_BUCKET); return bucket; });
  return { db: { storage: { from } } as never, bucket, uploaded, removed };
}

beforeEach(() => { renderVariants.mockReset(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('storeGalleryPhoto', () => {
  it('uploads both sizes and returns their paths and the largest size dimensions', async () => {
    renderVariants.mockResolvedValue(variants);
    const { db, uploaded } = fakeDb();
    const out = await storeGalleryPhoto(db, Buffer.from('x'));
    expect(out).not.toBeNull();
    expect(out!.width).toBe(1080);
    expect(out!.height).toBe(810);
    expect(out!.paths).toEqual([galleryPath(out!.id, 640), galleryPath(out!.id, 1080)]);
    expect(uploaded).toEqual(out!.paths);
  });

  it('returns null and uploads nothing when the image cannot be decoded', async () => {
    renderVariants.mockRejectedValue(new Error('unsupported image'));
    const { db, bucket } = fakeDb();
    expect(await storeGalleryPhoto(db, Buffer.from('x'))).toBeNull();
    expect(bucket.upload).not.toHaveBeenCalled();
  });

  it('removes the copy already stored when the second upload fails, so no half photo is left', async () => {
    renderVariants.mockResolvedValue(variants);
    const { db, removed, uploaded } = fakeDb({ failUploadAt: 1 });
    expect(await storeGalleryPhoto(db, Buffer.from('x'))).toBeNull();
    expect(removed).toEqual([uploaded]);
  });

  it('does not call remove when the first upload fails', async () => {
    renderVariants.mockResolvedValue(variants);
    const { db, bucket } = fakeDb({ failUploadAt: 0 });
    expect(await storeGalleryPhoto(db, Buffer.from('x'))).toBeNull();
    expect(bucket.remove).not.toHaveBeenCalled();
  });
});

describe('signGalleryPaths', () => {
  it('returns an empty map without calling storage for no paths', async () => {
    const { db, bucket } = fakeDb();
    expect((await signGalleryPaths(db, [])).size).toBe(0);
    expect(bucket.createSignedUrls).not.toHaveBeenCalled();
  });

  it('maps path to signed URL and leaves out a path that could not be signed', async () => {
    const { db, bucket } = fakeDb({ signed: { data: [{ path: 'p1', signedUrl: 'https://x/1' }, { path: 'p2', signedUrl: null }, { path: null, signedUrl: 'https://x/3' }], error: null } });
    const out = await signGalleryPaths(db, ['p1', 'p2']);
    expect([...out]).toEqual([['p1', 'https://x/1']]);
    expect(bucket.createSignedUrls).toHaveBeenCalledWith(['p1', 'p2'], GALLERY_SIGNED_SECONDS);
  });

  it('throws when storage reports an error', async () => {
    const { db } = fakeDb({ signed: { data: null, error: { message: 'nope' } } });
    await expect(signGalleryPaths(db, ['p1'])).rejects.toThrow('nope');
  });
});
