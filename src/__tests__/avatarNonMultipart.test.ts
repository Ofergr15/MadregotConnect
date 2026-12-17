import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: vi.fn() }));
vi.mock('@/lib/images/variants-server', () => ({ storeVariants: vi.fn() }));

import { POST } from '@/app/api/athletes/avatar/route';

/** Q-163: a non-multipart upload is a client error (400), never a 500. */
describe('POST /api/athletes/avatar content type', () => {
  it('answers 400 for a JSON body', async () => {
    const res = await POST(new Request('http://x/api/athletes/avatar', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/multipart\/form-data/);
  });

  it('answers 400 with no content type', async () => {
    const res = await POST(new Request('http://x/api/athletes/avatar', { method: 'POST' }));
    expect(res.status).toBe(400);
  });

  it('answers 400 for a malformed multipart body', async () => {
    const res = await POST(new Request('http://x/api/athletes/avatar', {
      method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=zz' }, body: 'garbage',
    }));
    expect(res.status).toBe(400);
  });
});
