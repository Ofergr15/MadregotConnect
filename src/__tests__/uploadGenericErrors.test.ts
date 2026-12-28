import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/athletes/avatar and POST /api/events/images used to hand the client the storage
 * layer's own words ("Upload failed: new row violates row-level security policy …", bucket
 * names, paths) and — for the avatar — any thrown exception's message. Same fix as
 * feed/media (#555): one generic line to the client, the detail in the server log.
 */
const upload = vi.fn();
const update = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: { from: () => ({ upload, getPublicUrl: () => ({ data: { publicUrl: 'https://x/p.webp' } }) }) },
    from: () => ({ update: () => ({ eq: update }) }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireCallerForAthlete: async () => ({ denied: null }),
  requireStaff: async () => null,
}));
vi.mock('sharp', () => {
  const chain = { rotate: () => chain, resize: () => chain, flatten: () => chain, webp: () => chain, jpeg: () => chain, metadata: async () => ({ format: 'jpeg' }), toBuffer: async () => Buffer.from([1, 2, 3]) };
  return { default: () => chain };
});

const avatar = await import('@/app/api/athletes/avatar/route');
const images = await import('@/app/api/events/images/route');

function form(extra: Record<string, string>) {
  const f = new FormData();
  f.set('file', new File([new Uint8Array([1, 2, 3])], 'p.jpg', { type: 'image/jpeg' }));
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
}
const avatarReq = () => new Request('http://x/api/athletes/avatar', { method: 'POST', body: form({ athleteId: 'a1' }) });
const imageReq = () => new Request('http://x/api/events/images', { method: 'POST', body: form({ slot: 'cover' }) });

const RLS = 'new row violates row-level security policy for bucket avatars';

afterEach(() => { vi.restoreAllMocks(); upload.mockReset(); update.mockReset(); });

describe('POST /api/athletes/avatar errors', () => {
  it('a storage rejection is a generic message to the client and the raw detail in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockResolvedValue({ error: { message: RLS } });
    const res = await avatar.POST(avatarReq());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Upload failed, please try again' });
    expect(JSON.stringify(body)).not.toContain('row-level');
    expect(log.mock.calls.flat().join(' ')).toContain('row-level security policy');
  });

  it('a thrown exception (e.g. the row update) is the same generic message, its text only in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockResolvedValue({ error: null });
    update.mockResolvedValue({ error: new Error('connect ECONNREFUSED 10.0.0.7:5432') });
    const res = await avatar.POST(avatarReq());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Upload failed, please try again' });
    expect(log.mock.calls.flat().map(String).join(' ')).toContain('ECONNREFUSED');
  });

  it('a good upload still returns the avatar url', async () => {
    upload.mockResolvedValue({ error: null });
    update.mockResolvedValue({ error: null });
    const res = await avatar.POST(avatarReq());
    expect(res.status).toBe(200);
    expect((await res.json()).avatarUrl).toMatch(/^https:\/\/x\/p\.webp\?v=\d+$/);
  });
});

describe('POST /api/events/images errors', () => {
  it('a storage rejection is a generic message to the client and the raw detail in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockResolvedValue({ error: { message: RLS.replace('avatars', 'event-images') } });
    const res = await images.POST(imageReq());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Failed to upload image' });
    expect(JSON.stringify(body)).not.toContain('row-level');
    expect(log.mock.calls.flat().join(' ')).toContain('event-images');
  });

  it('a good upload still returns the url', async () => {
    upload.mockResolvedValue({ error: null });
    const res = await images.POST(imageReq());
    expect(res.status).toBe(200);
    expect((await res.json()).url).toBe('https://x/p.webp');
  });
});
