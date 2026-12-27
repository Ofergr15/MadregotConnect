// POST /api/run-chat/token: the token carries the time it was made only with the chats lock on. Real SDK signing, made-up keys, no network.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamChat } from 'stream-chat';

const ME = '11111111-1111-4111-8111-111111111111';
const stream = new StreamChat('key', 'made-up-secret');
stream.upsertUser = (async () => ({})) as never;
vi.mock('@/lib/auth-session', () => ({ authError: () => new Response(null, { status: 401 }), requireSession: async () => ({ ok: true, user: { athleteId: ME, email: 'dana@example.test', name: 'Dana', role: 'runner', isStaff: false } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => stream, ensureAiUser: async () => {}, aiCoachAvatarUrl: () => '', humanCoachAvatarUrl: () => '' }));
const { POST } = await import('@/app/api/run-chat/token/route');
const payload = async () => {
  const { token } = await (await POST(new Request('https://club.example/api/run-chat/token', { method: 'POST' }))).json() as { token: string };
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
};

afterEach(() => { vi.unstubAllEnvs(); });
describe('the chat token', () => {
  it.each(['', 'off', 'ON'])('lock %j: as it was, no time', async (v) => {
    vi.stubEnv('SELF_DELETE_CHATS', v);
    expect(await payload()).toEqual({ user_id: ME });
  });
  it('lock on: the time, a minute early', async () => {
    vi.stubEnv('SELF_DELETE_CHATS', 'on');
    const { iat, ...rest } = await payload();
    expect(rest).toEqual({ user_id: ME });
    expect(Math.abs(Date.now() / 1000 - 60 - Number(iat))).toBeLessThan(5);
  });
});
