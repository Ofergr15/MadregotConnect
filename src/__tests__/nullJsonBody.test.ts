// `request.json().catch(() => ({}))` guards a body that is not JSON, not one that is JSON
// and not an object: `null` parses, skips the catch, and `body.ids` throws — a 500.
import { describe, expect, it, vi } from 'vitest';
import { readJsonObject } from '@/lib/api/parse-body';

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'c', isStaff: true, isSuperUser: false, role: 'coach' } }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => { throw new Error('no db read expected'); } }) }));

const req = (body: string) => new Request('http://x', { method: 'POST', body });

describe('readJsonObject', () => {
  it.each(['null', '5', '"s"', '[1,2]', 'true', '{bad', ''])('%s → {}', async (b) => {
    expect(await readJsonObject(req(b))).toEqual({});
  });
  it('an object comes through', async () => {
    expect(await readJsonObject(req('{"ids":["a"]}'))).toEqual({ ids: ['a'] });
  });
});

describe('a route on a JSON null body', () => {
  it('workout-feedback/handled answers 400, not a TypeError', async () => {
    const { POST } = await import('@/app/api/workout-feedback/handled/route');
    const r = await POST(req('null'));
    expect(r.status).toBe(400);
  });
});
