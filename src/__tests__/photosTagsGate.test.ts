import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolve = vi.fn();
const enabled = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (...a: unknown[]) => resolve(...a) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => enabled(...a) }));

import { tagsGate } from '@/lib/photos/tags-gate';

const req = new Request('http://localhost/api/photos/tags');

beforeEach(() => {
  resolve.mockReset();
  enabled.mockReset();
});

describe('tagsGate', () => {
  it('passes the caller\'s own denial straight through', async () => {
    const denied = new Response(null, { status: 401 });
    resolve.mockResolvedValue({ denied });
    const out = await tagsGate(req);
    expect(out.denied).toBe(denied);
    expect(out.actor).toBeUndefined();
    expect(enabled).not.toHaveBeenCalled();
  });

  it('403 for a verified caller with no athlete row, without reading the flag', async () => {
    resolve.mockResolvedValue({ caller: { athleteId: null, isStaff: true, isSuperUser: false } });
    const out = await tagsGate(req);
    expect(out.denied?.status).toBe(403);
    expect(enabled).not.toHaveBeenCalled();
  });

  it('404 while photos_social is off for that athlete', async () => {
    resolve.mockResolvedValue({ caller: { athleteId: 'a1', isStaff: false, isSuperUser: false } });
    enabled.mockResolvedValue(false);
    const out = await tagsGate(req);
    expect(out.denied?.status).toBe(404);
    expect(enabled).toHaveBeenCalledWith('photos_social', 'a1');
  });

  it('a failed flag read counts as off (404), never as on', async () => {
    resolve.mockResolvedValue({ caller: { athleteId: 'a1', isStaff: true, isSuperUser: true } });
    enabled.mockRejectedValue(new Error('db down'));
    const out = await tagsGate(req);
    expect(out.denied?.status).toBe(404);
    expect(out.actor).toBeUndefined();
  });

  it('returns the actor for a member, not staff', async () => {
    resolve.mockResolvedValue({ caller: { athleteId: 'a1', isStaff: false, isSuperUser: false } });
    enabled.mockResolvedValue(true);
    expect(await tagsGate(req)).toEqual({ actor: { athleteId: 'a1', isStaff: false } });
  });

  it('marks staff and super users as staff', async () => {
    enabled.mockResolvedValue(true);
    resolve.mockResolvedValue({ caller: { athleteId: 'a2', isStaff: true, isSuperUser: false } });
    expect((await tagsGate(req)).actor?.isStaff).toBe(true);
    resolve.mockResolvedValue({ caller: { athleteId: 'a3', isStaff: false, isSuperUser: true } });
    expect((await tagsGate(req)).actor?.isStaff).toBe(true);
  });
});
