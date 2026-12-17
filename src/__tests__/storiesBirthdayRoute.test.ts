import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

const storyGate = vi.fn();
vi.mock('@/lib/stories/gate', () => ({
  storyGate: (...a: unknown[]) => storyGate(...a),
}));

import { GET } from '@/app/api/stories/birthday/route';

const req = () => new Request('https://example.test/api/stories/birthday');

describe('GET /api/stories/birthday', () => {
  beforeEach(() => {
    resolveVerifiedCaller.mockReset();
    storyGate.mockReset();
  });

  it('returns the gate response untouched for an unverified caller', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: null });
    expect((await GET(req())).status).toBe(401);
    expect(storyGate).not.toHaveBeenCalled();
  });

  it('answers 404 when the story is not open to this caller', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-1', role: 'runner', roles: [] } });
    storyGate.mockResolvedValue({ allowed: false });
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ allowed: false, error: 'not found' });
  });

  it('passes the caller\'s athlete id and admin flag, and reports the gate state', async () => {
    resolveVerifiedCaller.mockResolvedValue({
      denied: null,
      caller: { athleteId: 'a-1', role: 'admin', roles: [], viewingAsBy: 'owner-1' },
    });
    storyGate.mockResolvedValue({ allowed: true, tester: true, preview: false, state: 'on' });
    const res = await GET(req());
    expect(storyGate).toHaveBeenCalledWith('birthday', 'a-1', { isAdmin: true });
    expect(await res.json()).toEqual({ allowed: true, tester: true, preview: false, state: 'on', viewingAs: true });
  });

  it('treats a plain runner as non-admin and not viewing-as', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-2', role: 'runner', roles: [], isSuperUser: false } });
    storyGate.mockResolvedValue({ allowed: true, tester: false, preview: false, state: 'on' });
    const res = await GET(req());
    expect(storyGate).toHaveBeenCalledWith('birthday', 'a-2', { isAdmin: false });
    expect((await res.json()).viewingAs).toBe(false);
  });
});
