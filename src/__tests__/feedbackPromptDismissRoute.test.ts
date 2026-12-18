import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

const calls: { table?: string; patch?: Record<string, unknown>; eq: [string, unknown][]; is?: [string, unknown] } = { eq: [] };
let result: { error: unknown } = { error: null };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      calls.table = table;
      const chain = {
        update: (patch: Record<string, unknown>) => { calls.patch = patch; return chain; },
        eq: (col: string, val: unknown) => { calls.eq.push([col, val]); return chain; },
        is: (col: string, val: unknown) => { calls.is = [col, val]; return Promise.resolve(result); },
      };
      return chain;
    },
  }),
}));

import { POST } from '@/app/api/feedback-prompts/[activityId]/dismiss/route';

const req = () => new Request('https://example.test/api/feedback-prompts/act-1/dismiss', { method: 'POST' });
const ctx = (activityId = 'act-1') => ({ params: Promise.resolve({ activityId }) });

describe('POST /api/feedback-prompts/[activityId]/dismiss', () => {
  beforeEach(() => {
    resolveVerifiedCaller.mockReset();
    calls.eq = [];
    calls.table = undefined;
    calls.patch = undefined;
    calls.is = undefined;
    result = { error: null };
  });

  it('returns the gate response untouched when the caller is not verified', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: null });
    expect((await POST(req(), ctx())).status).toBe(401);
    expect(calls.table).toBeUndefined();
  });

  it('refuses a caller with no athlete row', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: null } });
    expect((await POST(req(), ctx())).status).toBe(403);
    expect(calls.table).toBeUndefined();
  });

  it('is read-only while viewing as someone else', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-1', viewingAsBy: 'owner' } });
    expect((await POST(req(), ctx())).status).toBe(403);
    expect(calls.table).toBeUndefined();
  });

  it('dismisses only the caller\'s own, still-open prompt', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-1' } });
    const res = await POST(req(), ctx('act-9'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(calls.table).toBe('feedback_prompts');
    expect(typeof calls.patch?.dismissed_at).toBe('string');
    expect(calls.eq).toEqual([['athlete_id', 'a-1'], ['activity_id', 'act-9']]);
    expect(calls.is).toEqual(['dismissed_at', null]);
  });

  it('answers 500 when the write fails', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a-1' } });
    result = { error: { message: 'x' } };
    expect((await POST(req(), ctx())).status).toBe(500);
  });
});
