import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

/**
 * A profile photo is stored as a JPEG the server made: no metadata from the sent file (so no
 * location), the server's own type and name, a size limit, and a file that is not a readable
 * image is refused. Made-up images only.
 */
const upload = vi.fn(async (_p: string, _b: Buffer, _o: unknown) => ({ error: null }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: { from: () => ({ upload, remove: async () => ({ error: null }), getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x/avatars/${p}` } }) }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }) }));
vi.mock('@/lib/images/variants-server', () => ({ storeVariants: vi.fn(async () => []) }));

const { POST } = await import('@/app/api/athletes/avatar/route');

const send = (bytes: Uint8Array<ArrayBuffer>, name = 'me.png', type = 'image/png') => {
  const f = new FormData();
  f.set('file', new File([bytes], name, { type }));
  f.set('athleteId', 'a1');
  return POST(new Request('http://x/api/athletes/avatar', { method: 'POST', body: f }));
};

describe('a profile photo upload', () => {
  it('is stored as a JPEG with none of the metadata it was sent with', async () => {
    const withMeta = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0af' } })
      .withExif({ IFD0: { Copyright: 'sent-with-the-file' } })
      .jpeg().toBuffer();
    expect(withMeta.includes(Buffer.from('sent-with-the-file'))).toBe(true);
    upload.mockClear();
    const res = await send(new Uint8Array(withMeta), 'x.php', 'image/png');
    expect(res.status).toBe(200);
    const [path, stored, opts] = upload.mock.calls[0];
    expect(path).toMatch(/^a1\/[0-9a-f-]{36}\.jpg$/);
    expect(opts).toMatchObject({ contentType: 'image/jpeg' });
    expect(stored.includes(Buffer.from('sent-with-the-file'))).toBe(false);
    const meta = await sharp(stored).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.exif).toBeUndefined();
  });

  it('is refused when it is not a readable image', async () => {
    upload.mockClear();
    const res = await send(new Uint8Array([1, 2, 3, 4]));
    expect(res.status).toBe(415);
    expect(upload).not.toHaveBeenCalled();
  });

  it('is refused when it is too large, before it is decoded', async () => {
    upload.mockClear();
    const res = await send(new Uint8Array(5 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe('payload_too_large');
    expect(upload).not.toHaveBeenCalled();
  });

  it('is turned upright and keeps no orientation tag', async () => {
    const sideways = await sharp({ create: { width: 8, height: 4, channels: 3, background: '#0af' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    upload.mockClear();
    expect((await send(new Uint8Array(sideways), 'p.jpg', 'image/jpeg')).status).toBe(200);
    const meta = await sharp(upload.mock.calls[0][1]).metadata();
    expect([meta.width, meta.height]).toEqual([4, 8]);
    expect(meta.orientation).toBeUndefined();
  });

  it('keeps no location from the photo', async () => {
    const withGps = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0af' } })
      .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '32/1 5/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '34/1 46/1 0/1' } })
      .jpeg().toBuffer();
    expect((await sharp(withGps).metadata()).exif).toBeDefined();
    upload.mockClear();
    expect((await send(new Uint8Array(withGps), 'p.jpg', 'image/jpeg')).status).toBe(200);
    expect((await sharp(upload.mock.calls[0][1]).metadata()).exif).toBeUndefined();
  });

  it('puts a transparent photo on white, not black', async () => {
    const clear = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    upload.mockClear();
    expect((await send(new Uint8Array(clear))).status).toBe(200);
    const { data } = await sharp(upload.mock.calls[0][1]).raw().toBuffer({ resolveWithObject: true });
    expect(Math.min(...data)).toBeGreaterThan(240);
  });

  it('is capped at 1024 px on its longest side', async () => {
    const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#0af' } }).jpeg().toBuffer();
    upload.mockClear();
    expect((await send(new Uint8Array(big), 'p.jpg', 'image/jpeg')).status).toBe(200);
    const meta = await sharp(upload.mock.calls[0][1]).metadata();
    expect([meta.width, meta.height]).toEqual([1024, 512]);
  });

  it('refuses a vector image', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
    upload.mockClear();
    const res = await send(new Uint8Array(svg), 'p.svg', 'image/svg+xml');
    expect(res.status).toBe(415);
    expect((await res.json()).code).toBe('photo_format');
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses an image with more pixels than a profile photo needs', async () => {
    const huge = await sharp({ create: { width: 10000, height: 7000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
    upload.mockClear();
    const res = await send(new Uint8Array(huge));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe('photo_dimensions');
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses a JPEG cut off before its end (libvips stops even with failOn error)', async () => {
    const full = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#a50' } }).jpeg().toBuffer();
    upload.mockClear();
    const res = await send(new Uint8Array(full.subarray(0, full.length - 40)), 'cam.jpg', 'image/jpeg');
    expect(res.status).toBe(415);
    expect(upload).not.toHaveBeenCalled();
  });

  it('takes a real image sent with no type', async () => {
    const plain = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0af' } }).jpeg().toBuffer();
    upload.mockClear();
    expect((await send(new Uint8Array(plain), 'p', '')).status).toBe(200);
  });
});
