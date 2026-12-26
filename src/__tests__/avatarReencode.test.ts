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

  it('is refused when it is too large, before it is read', async () => {
    upload.mockClear();
    const res = await send(new Uint8Array(16 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect(upload).not.toHaveBeenCalled();
  });
});
