import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

/**
 * POST /api/feed/media used to hand the client the storage layer's own words ("Upload failed:
 * new row violates row-level security policy for table objects", bucket names, paths) and any
 * thrown exception's message. The client now gets one generic line; the log gets the error's name or code.
 */
const upload = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: { from: () => ({ upload, getPublicUrl: () => ({ data: { publicUrl: 'https://x/p.jpg' } }) }) },
  }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireAthlete: async () => ({ ok: true, user: { athleteId: 'a1', name: 'A', isStaff: false } }),
}));

const { POST } = await import('@/app/api/feed/media/route');

// A real picture: a file the server cannot read is refused before it reaches the storage.
const PHOTO = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#888' } }).jpeg().toBuffer();

function request() {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(PHOTO)], 'p.jpg', { type: 'image/jpeg' }));
  return new Request('http://x/api/feed/media', { method: 'POST', body: form });
}

afterEach(() => { vi.restoreAllMocks(); upload.mockReset(); });

describe('POST /api/feed/media errors', () => {
  it('a storage rejection is a generic message to the client, and its name and status in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockResolvedValue({ error: { name: 'StorageApiError', status: 403, message: 'new row violates row-level security policy for bucket feed-media' } });
    const res = await POST(request());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Upload failed, please try again' });
    expect(JSON.stringify(body)).not.toContain('row-level');
    const said = log.mock.calls.flat().join(' ');
    expect(said).toContain('StorageApiError 403');
    expect(said).not.toContain('row-level');
  });

  it('a thrown exception is the same generic message, and its code in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.7:5432'), { code: 'ECONNREFUSED' }));
    const res = await POST(request());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Upload failed, please try again' });
    const said = log.mock.calls.flat().map(String).join(' ');
    expect(said).toContain('ECONNREFUSED');
    expect(said).not.toContain('10.0.0.7');
  });

  it('a good upload still returns the descriptor', async () => {
    upload.mockResolvedValue({ error: null });
    const res = await POST(request());
    expect(res.status).toBe(200);
    // A real picture also gets its smaller copies, which the address names.
    expect((await res.json()).media.url).toBe('https://x/p.jpg?sz=640-1080');
  });
});
