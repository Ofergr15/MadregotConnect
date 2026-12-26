import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Q-190: every avatar upload is a NEW object, the new URL is saved, and the previous upload
 * (with its variants) is deleted best effort, never failing the upload.
 */
const BASE = 'https://zrrklhonqtzycayjdbor.supabase.co/storage/v1/object/public/avatars';
const ME = 'a1';

const upload = vi.fn();
const remove = vi.fn();
const update = vi.fn();
let previous: string | null = null;
let selectThrows = false;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: {
      from: () => ({
        upload,
        remove,
        getPublicUrl: (path: string) => ({ data: { publicUrl: `${BASE}/${path}` } }),
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (selectThrows) throw new Error('db down');
            return { data: previous === undefined ? null : { avatar_url: previous }, error: null };
          },
        }),
      }),
      update: (row: unknown) => ({ eq: (_c: string, id: string) => update(row, id) }),
    }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }) }));
vi.mock('@/lib/images/variants-server', () => ({ storeVariants: vi.fn(async () => [128, 512]) }));

const { POST } = await import('@/app/api/athletes/avatar/route');
// A real (tiny) image: the route re-encodes every upload, and three made-up bytes are not one.
const { default: sharp } = await import('sharp');
const JPEG = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f80' } }).jpeg().toBuffer();

function req(name = 'me.JPG') {
  const f = new FormData();
  f.set('file', new File([new Uint8Array(JPEG)], name, { type: 'image/jpeg' }));
  f.set('athleteId', ME);
  return new Request('http://x/api/athletes/avatar', { method: 'POST', body: f });
}

const UUID_PATH = new RegExp(`^${ME}/[0-9a-f-]{36}\\.jpg$`);

beforeEach(() => {
  upload.mockResolvedValue({ error: null });
  remove.mockResolvedValue({ data: [], error: null });
  update.mockResolvedValue({ error: null });
  previous = null;
  selectThrows = false;
});
afterEach(() => { vi.restoreAllMocks(); upload.mockReset(); remove.mockReset(); update.mockReset(); });

describe('POST /api/athletes/avatar — a new path per upload', () => {
  it('writes a unique path (no upsert) and saves its URL in avatar_url', async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    const [path, , opts] = upload.mock.calls[0];
    expect(path).toMatch(UUID_PATH);
    expect(opts).toMatchObject({ upsert: false, contentType: 'image/jpeg' });
    const { avatarUrl } = await res.json();
    expect(avatarUrl).toMatch(new RegExp(`^${BASE}/${path}\\?v=\\d+&sz=128-512$`));
    expect(update).toHaveBeenCalledWith({ avatar_url: avatarUrl }, ME);
  });

  it('two uploads never share a path', async () => {
    await POST(req());
    await POST(req());
    expect(upload.mock.calls[0][0]).not.toBe(upload.mock.calls[1][0]);
  });

  it('a strange extension falls back to jpg', async () => {
    await POST(req('x.p/../ng'));
    expect(upload.mock.calls[0][0]).toMatch(UUID_PATH);
  });

  it('deletes an old-layout photo and its variants after the new URL is saved', async () => {
    previous = `${BASE}/${ME}.jpg?v=1&sz=128-512`;
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith([`${ME}.jpg`, `sized/${ME}@128.webp`, `sized/${ME}@512.webp`]);
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
  });

  it('deletes a new-layout photo and its variants', async () => {
    previous = `${BASE}/${ME}/old-1.png?v=1`;
    await POST(req());
    expect(remove).toHaveBeenCalledWith([`${ME}/old-1.png`, `${ME}/sized/old-1@128.webp`, `${ME}/sized/old-1@512.webp`]);
  });

  it.each([
    ['a Strava photo', 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/1/large.jpg'],
    ['another project', `https://someoneelse.supabase.co/storage/v1/object/public/avatars/${ME}.jpg`],
    ["another member's upload", `${BASE}/a2/x.jpg`],
    ['a look-alike id', `${BASE}/${ME}x.jpg`],
    ['another bucket', BASE.replace('/avatars', '/feed-media') + `/${ME}/p.jpg`],
    ['a traversal', `${BASE}/${ME}/..%2Fa2%2Fx.jpg`],
  ])('leaves %s alone', async (_n, url) => {
    previous = url;
    expect((await POST(req())).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });

  it('a failed delete (storage error) still succeeds, logged without ids or paths', async () => {
    previous = `${BASE}/${ME}.jpg?v=1`;
    remove.mockResolvedValue({ data: null, error: { message: `Object not found: avatars/${ME}.jpg` } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).not.toContain(ME);
  });

  it('a thrown delete still succeeds', async () => {
    previous = `${BASE}/${ME}.jpg?v=1`;
    remove.mockRejectedValue(new Error('network'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await POST(req())).status).toBe(200);
  });

  it('a failed read of the previous photo still uploads (nothing deleted)', async () => {
    selectThrows = true;
    expect((await POST(req())).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });

  it('a failed row update deletes nothing: the old photo is still the saved one', async () => {
    previous = `${BASE}/${ME}.jpg?v=1`;
    update.mockResolvedValue({ error: new Error('db down') });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await POST(req())).status).toBe(500);
    expect(remove).not.toHaveBeenCalled();
  });

  it('Q-163 400 for a non-multipart body is intact', async () => {
    const res = await POST(new Request('http://x/api/athletes/avatar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    expect(res.status).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });
});
