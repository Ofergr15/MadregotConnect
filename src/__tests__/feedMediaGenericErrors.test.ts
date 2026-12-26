import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

/**
 * POST /api/feed/media used to hand the client the storage layer's own words ("Upload failed:
 * new row violates row-level security policy for table objects", bucket names, paths) and any
 * thrown exception's message. The client now gets one generic line; the detail is logged.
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
  it('a storage rejection is a generic message to the client and the raw detail in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockResolvedValue({ error: { message: 'new row violates row-level security policy for bucket feed-media' } });
    const res = await POST(request());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Upload failed, please try again' });
    expect(JSON.stringify(body)).not.toContain('row-level');
    expect(log.mock.calls.flat().join(' ')).toContain('row-level security policy');
  });

  it('a thrown exception is the same generic message, its text only in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    upload.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.7:5432'));
    const res = await POST(request());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Upload failed, please try again' });
    expect(log.mock.calls.flat().map(String).join(' ')).toContain('ECONNREFUSED');
  });

  it('a good upload still returns the descriptor', async () => {
    upload.mockResolvedValue({ error: null });
    const res = await POST(request());
    expect(res.status).toBe(200);
    // A real picture also gets its smaller copies, which the address names.
    expect((await res.json()).media.url).toBe('https://x/p.jpg?sz=640-1080');
  });
});
