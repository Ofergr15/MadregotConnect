import { beforeEach, describe, expect, it, vi } from 'vitest';

/** GET /api/admin/cheers/suggestions — approver-only; a failed read answers an empty list, not a 500. */

const requireApprover = vi.fn();
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: (req: Request) => requireApprover(req) }));
const cheerSuggestions = vi.fn();
vi.mock('@/lib/publish/server', () => ({ cheerSuggestions: (...a: unknown[]) => cheerSuggestions(...a) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ marker: 'db' }) }));

const { GET } = await import('@/app/api/admin/cheers/suggestions/route');
const req = () => new Request('http://x/api/admin/cheers/suggestions');

beforeEach(() => {
  vi.clearAllMocks();
  requireApprover.mockResolvedValue({ denied: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/admin/cheers/suggestions', () => {
  it('returns the approver gate\'s refusal and reads nothing', async () => {
    requireApprover.mockResolvedValue({ denied: new Response('no', { status: 403 }) });
    expect((await GET(req())).status).toBe(403);
    expect(cheerSuggestions).not.toHaveBeenCalled();
  });

  it('returns the suggestions', async () => {
    const s = [{ athleteId: 'a1', name: 'Synthetic Runner', reason: 'pr', detail: '5K', line: 'x', at: '2026-12-17T08:00:00Z' }];
    cheerSuggestions.mockResolvedValue(s);
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ suggestions: s });
    expect(cheerSuggestions).toHaveBeenCalledWith({ marker: 'db' });
  });

  it('answers an empty list when the read fails', async () => {
    cheerSuggestions.mockRejectedValue(new Error('db down'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ suggestions: [] });
  });
});
