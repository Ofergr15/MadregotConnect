import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

const painRecipientNames = vi.fn();
vi.mock('@/lib/feedback/pain-server', () => ({
  painRecipientNames: (...a: unknown[]) => painRecipientNames(...a),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ marker: 'db' }) }));

import { GET } from '@/app/api/pain-reports/recipients/route';

const req = () => new Request('https://example.test/api/pain-reports/recipients');

describe('GET /api/pain-reports/recipients', () => {
  beforeEach(() => {
    resolveVerifiedCaller.mockReset();
    painRecipientNames.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('returns the gate response untouched when the caller is not verified', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: null });
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(painRecipientNames).not.toHaveBeenCalled();
  });

  it('answers an empty list for a caller with no athlete row, without reading recipients', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: null } });
    const res = await GET(req());
    expect(await res.json()).toEqual({ names: [] });
    expect(painRecipientNames).not.toHaveBeenCalled();
  });

  it('resolves the names for the caller\'s own athlete id', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-1' } });
    painRecipientNames.mockResolvedValue(['Coach One', 'Coach Two']);
    const res = await GET(req());
    expect(await res.json()).toEqual({ names: ['Coach One', 'Coach Two'] });
    expect(painRecipientNames).toHaveBeenCalledWith({ marker: 'db' }, 'a-1');
  });

  it('answers 500 with the message when the resolver throws', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-1' } });
    painRecipientNames.mockRejectedValue(new Error('boom'));
    const res = await GET(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'boom' });
  });
});
