import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { storeVariants } from '@/lib/images/variants-server';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: vi.fn() }));
vi.mock('@/lib/images/variants-server', () => ({ storeVariants: vi.fn() }));

import { POST } from '@/app/api/athletes/avatar/route';

const URL_ = 'http://x/api/athletes/avatar';
const post = (form: FormData) => POST(new Request(URL_, { method: 'POST', body: form }));
// A real (tiny) PNG: the route re-encodes every upload, and three made-up bytes are not an image.
const { default: sharp } = await import('sharp');
const PNG = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f80' } }).png().toBuffer();
const png = () => new File([new Uint8Array(PNG)], 'me.png', { type: 'image/png' });

beforeEach(() => {
  vi.mocked(requireCallerForAthlete).mockReset();
  vi.mocked(createServerClient).mockReset();
  vi.mocked(storeVariants).mockReset();
});

/** Q-163: a non-multipart or malformed upload is a client error (400), never a 500. */
describe('POST /api/athletes/avatar content type', () => {
  it('answers 400 for a JSON body', async () => {
    const res = await POST(new Request(URL_, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/multipart\/form-data/);
  });

  it('answers 400 with no content type', async () => {
    const res = await POST(new Request(URL_, { method: 'POST' }));
    expect(res.status).toBe(400);
  });

  it('answers 400 for a malformed multipart body', async () => {
    const res = await POST(new Request(URL_, {
      method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=zz' }, body: 'garbage',
    }));
    expect(res.status).toBe(400);
  });

  it('answers 400 for multipart with no boundary', async () => {
    const res = await POST(new Request(URL_, {
      method: 'POST', headers: { 'content-type': 'multipart/form-data' }, body: 'garbage',
    }));
    expect(res.status).toBe(400);
  });

  it('answers 400 when the file part is missing', async () => {
    const form = new FormData();
    form.set('athleteId', 'a1');
    const res = await post(form);
    expect(res.status).toBe(400);
    expect(requireCallerForAthlete).not.toHaveBeenCalled();
  });

  it('answers 400 when `file` is a text field, not a file part', async () => {
    const form = new FormData();
    form.set('file', 'not-a-file');
    form.set('athleteId', 'a1');
    const res = await post(form);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/file part/);
  });

  it('answers 400 when athleteId is a file part', async () => {
    const form = new FormData();
    form.set('file', png());
    form.set('athleteId', new File(['a1'], 'id.txt', { type: 'text/plain' }));
    const res = await post(form);
    expect(res.status).toBe(400);
  });
});

describe('POST /api/athletes/avatar happy path (unchanged)', () => {
  it('uploads, stores variants and saves avatar_url for an allowed caller', async () => {
    vi.mocked(requireCallerForAthlete).mockResolvedValue({ denied: null } as never);
    vi.mocked(storeVariants).mockResolvedValue([128, 512] as never);
    const upload = vi.fn().mockResolvedValue({ error: null });
    const getPublicUrl = vi.fn((p: string) => ({ data: { publicUrl: `https://cdn/avatars/${p}` } }));
    const eq = vi.fn().mockResolvedValue({ error: null });
    const update = vi.fn().mockReturnValue({ eq });
    vi.mocked(createServerClient).mockReturnValue({
      storage: { from: vi.fn().mockReturnValue({ upload, getPublicUrl }) },
      from: vi.fn().mockReturnValue({ update }),
    } as never);

    const form = new FormData();
    form.set('file', png());
    form.set('athleteId', 'a1');
    const res = await post(form);

    expect(res.status).toBe(200);
    expect(requireCallerForAthlete).toHaveBeenCalledWith(expect.any(Request), 'a1');
    // Stored as the JPEG the server made, whatever was sent.
    expect(upload).toHaveBeenCalledWith(expect.stringMatching(/^a1\/[0-9a-f-]{36}\.jpg$/), expect.any(Buffer), expect.objectContaining({ contentType: 'image/jpeg', upsert: false }));
    expect(eq).toHaveBeenCalledWith('id', 'a1');
    expect((await res.json()).avatarUrl).toMatch(/^https:\/\/cdn\/avatars\/a1\/[0-9a-f-]{36}\.jpg\?v=\d+/);
  });

  it('keeps the permission check: a denied caller gets the denial, nothing is stored', async () => {
    const denied = new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 });
    vi.mocked(requireCallerForAthlete).mockResolvedValue({ denied } as never);
    const form = new FormData();
    form.set('file', png());
    form.set('athleteId', 'someone-else');
    const res = await post(form);
    expect(res.status).toBe(403);
    expect(createServerClient).not.toHaveBeenCalled();
  });
});
