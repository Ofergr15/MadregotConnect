import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireSession = vi.fn();
vi.mock('@/lib/auth-session', () => ({
  requireSession: (req: Request) => requireSession(req),
  authError: () => new Response(null, { status: 401 }),
}));

const recordOnbEvent = vi.fn();
vi.mock('@/lib/onboarding/events', () => ({
  deviceFromUa: (ua: string | null) => `dev:${ua}`,
  recordOnbEvent: (...a: unknown[]) => recordOnbEvent(...a),
}));

const touched: { table?: string; patch?: Record<string, unknown>; eq?: [string, unknown]; is?: [string, unknown] } = {};
let result: { error: unknown } = { error: null };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      touched.table = table;
      const chain = {
        update: (patch: Record<string, unknown>) => { touched.patch = patch; return chain; },
        eq: (c: string, v: unknown) => { touched.eq = [c, v]; return chain; },
        is: (c: string, v: unknown) => { touched.is = [c, v]; return Promise.resolve(result); },
      };
      return chain;
    },
  }),
}));

import { POST } from '@/app/api/onboarding/phone-open/route';

const req = () => new Request('https://example.test/api/onboarding/phone-open', { method: 'POST', headers: { 'user-agent': 'ua-x' } });

describe('POST /api/onboarding/phone-open', () => {
  beforeEach(() => {
    requireSession.mockReset();
    recordOnbEvent.mockReset();
    for (const k of Object.keys(touched)) delete (touched as Record<string, unknown>)[k];
    result = { error: null };
  });

  it('401s without a session', async () => {
    requireSession.mockResolvedValue({ ok: false });
    expect((await POST(req())).status).toBe(401);
    expect(touched.table).toBeUndefined();
  });

  it('is a quiet no-op for a session without an athlete row', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: null } });
    const res = await POST(req());
    expect(await res.json()).toEqual({ ok: true });
    expect(touched.table).toBeUndefined();
    expect(recordOnbEvent).not.toHaveBeenCalled();
  });

  it('stamps the caller\'s own row once and records the event', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: 'a-1' } });
    const res = await POST(req());
    expect(await res.json()).toEqual({ ok: true, recorded: true });
    expect(touched.table).toBe('athletes');
    expect(typeof touched.patch?.phone_app_opened_at).toBe('string');
    expect(touched.eq).toEqual(['id', 'a-1']);
    expect(touched.is).toEqual(['phone_app_opened_at', null]);
    expect(recordOnbEvent).toHaveBeenCalledWith({ step: 'phone_app_opened', athleteId: 'a-1', device: 'dev:ua-x' });
  });

  it('never shows the phone an error when the column is missing', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { athleteId: 'a-1' } });
    result = { error: { message: 'column does not exist' } };
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recorded: false });
  });
});
