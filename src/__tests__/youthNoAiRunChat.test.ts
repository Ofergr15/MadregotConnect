import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * No AI for youth (owner rule, 14.12; flag `youth_no_ai`, default off): POST /api/run-chat/[chatId]/ai never runs a model turn on a U21 youth's
 * run chat — whoever mentions @aicoach (the youth, the coach, an admin) — and a youth caller gets no turn either.
 * Refused before the turn is claimed, before Stream is read and before the model is called. Fails closed on a
 * failed youth read. An adult's chat is unchanged.
 */
const h = vi.hoisted(() => ({
  user: { athleteId: 'adult-1', isStaff: false } as Record<string, unknown>,
  chat: { id: 'chat-1', activity_id: 'act-1', athlete_id: 'adult-1', coach_id: 'coach-1', planned_text: null, planned_workout: null } as Record<string, unknown>,
  youth: { ids: new Set<string>(), failed: false },
  flag: 'on' as 'on' | 'off' | 'unread',
  claim: vi.fn(() => false),
  model: vi.fn(),
  stream: vi.fn(),
}));

vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: h.user }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: h.chat, error: null });
      return b;
    },
  }),
}));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/youth/flag-guard', () => ({ youthNoAi: async () => h.flag }));
vi.mock('@/lib/run-chat/ai-lock', () => ({ claimAiTurn: h.claim, releaseAiTurn: vi.fn() }));
vi.mock('@/lib/run-chat/ai-complete', () => ({ completeCoachTurn: h.model }));
vi.mock('@/lib/stream/server', () => ({
  getStreamServerClient: h.stream, CHANNEL_TYPE: 'messaging', channelId: (id: string) => id, ensureAiUser: vi.fn(), AI_USER_ID: 'aicoach',
}));

const call = async () => {
  const { POST } = await import('@/app/api/run-chat/[chatId]/ai/route');
  return POST(new Request('http://x/api/run-chat/chat-1/ai', { method: 'POST', body: JSON.stringify({ messageId: 'm1' }) }), {
    params: Promise.resolve({ chatId: 'chat-1' }),
  });
};

beforeEach(() => {
  h.user = { athleteId: 'adult-1', isStaff: false };
  h.chat = { ...h.chat, athlete_id: 'adult-1' };
  h.youth = { ids: new Set(['youth-1']), failed: false };
  h.flag = 'on';
  h.claim.mockClear();
  h.model.mockClear();
  h.stream.mockClear();
  // The question is read before the turn is claimed (who wrote it?), so a turn that is let through needs a channel.
  h.stream.mockReturnValue({
    channel: () => ({ watch: async () => {}, query: async () => ({ messages: [{ id: 'm1', text: '@aicoach', user: { id: h.user.athleteId } }] }) }),
  });
});

describe('no AI for youth: run-chat @aicoach', () => {
  it("an adult's own chat still reaches the turn (claimed; here deduped)", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, deduped: true });
    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.claim).toHaveBeenCalledWith('chat-1', 'm1');
    expect(h.model).not.toHaveBeenCalled();
  });

  it("a youth's own chat: 403 youth_no_ai, nothing claimed, no Stream read, no model call", async () => {
    h.user = { athleteId: 'youth-1', isStaff: false };
    h.chat = { ...h.chat, athlete_id: 'youth-1' };
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('youth_no_ai');
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.stream).not.toHaveBeenCalled();
    expect(h.model).not.toHaveBeenCalled();
  });

  it("staff (the coach, an admin) on a youth's chat: refused too", async () => {
    h.user = { athleteId: 'coach-1', isStaff: true };
    h.chat = { ...h.chat, athlete_id: 'youth-1' };
    const res = await call();
    expect(res.status).toBe(403);
    expect(h.claim).not.toHaveBeenCalled();
  });

  it('a youth caller who is the chat coach of an adult run: refused', async () => {
    h.user = { athleteId: 'youth-1', isStaff: false };
    h.chat = { ...h.chat, athlete_id: 'adult-1', coach_id: 'youth-1' };
    expect((await call()).status).toBe(403);
  });

  it('fails closed: a failed youth read refuses the turn', async () => {
    h.youth = { ids: new Set(), failed: true };
    expect((await call()).status).toBe(403);
    expect(h.claim).not.toHaveBeenCalled();
  });

  it('flag youth_no_ai off (the default): a youth chat behaves as before (turn claimed)', async () => {
    h.flag = 'off';
    h.user = { athleteId: 'youth-1', isStaff: false };
    h.chat = { ...h.chat, athlete_id: 'youth-1' };
    expect((await call()).status).toBe(200);
    expect(h.claim).toHaveBeenCalledTimes(1);
  });

  it('the switch was not read: refused for everybody, nothing claimed, no Stream read, no model call', async () => {
    h.flag = 'unread';
    h.youth = { ids: new Set(), failed: false };
    const res = await call();
    expect([res.status, (await res.json()).code]).toEqual([403, 'youth_no_ai']);
    for (const f of [h.claim, h.stream, h.model]) expect(f).not.toHaveBeenCalled();
  });

  it('fast path: no youth at all → unchanged', async () => {
    h.youth = { ids: new Set(), failed: false };
    expect((await call()).status).toBe(200);
  });
});

describe('aiWithheld', () => {
  it('owner youth, caller youth, failed read → withheld; otherwise not', async () => {
    const { aiWithheld } = await import('@/lib/youth/no-ai');
    const y = { ids: new Set(['y']), failed: false };
    expect(aiWithheld(y, 'y')).toBe(true);
    expect(aiWithheld(y, 'a', 'y')).toBe(true);
    expect(aiWithheld(y, 'a', 'b')).toBe(false);
    expect(aiWithheld({ ids: new Set(), failed: true }, 'a')).toBe(true);
    expect(aiWithheld({ ids: new Set(), failed: false }, 'a', 'b')).toBe(false);
  });
});
