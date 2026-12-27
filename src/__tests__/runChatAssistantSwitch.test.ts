// Run chat: the assistant's switch (`run_chat_ai`) on the route. The real route and the real switch reader; the DB, Stream and the model are fakes.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES, SERVER_READ_FEATURES } from '@/lib/features/flags';
import { resetAiLockForTests } from '@/lib/run-chat/ai-lock';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  user: {} as Record<string, unknown>, rows: [] as Record<string, unknown>[],
  read: 'ok' as 'ok' | 'error' | 'missing' | 'throws' | 'no member', noAiRead: 'ok' as 'ok' | 'error' | 'throws', chatThrows: false,
  youth: { ids: new Set<string>(), failed: false },
  stream: vi.fn(), ensureAi: vi.fn(async () => {}), sent: [] as Record<string, unknown>[], model: vi.fn(async () => 'the answer'),
}));

vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const filters: Row = {};
      const answer = () => {
        if (table === 'run_chats') {
          if (h.chatThrows) throw new Error('down');
          return { data: { id: 'chat-1', activity_id: 'act-1', athlete_id: 'runner-1', coach_id: 'coach-1', planned_text: 'plan', planned_workout: null }, error: null };
        }
        if (table === 'athletes') return { data: h.read === 'no member' ? null : { id: filters.id, group_id: null, role: 'runner', extra_roles: [], is_academy: false }, error: null };
        if (filters.feature === 'youth_no_ai' && h.noAiRead === 'throws') throw new Error('down');
        if (filters.feature === 'youth_no_ai' && h.noAiRead === 'error') return { data: null, error: { code: '', message: 'TimeoutError: The operation was aborted due to timeout' } };
        if (h.read === 'throws') throw new Error('down');
        if (h.read === 'error') return { data: null, error: { code: '57014', message: 'db timeout' } };
        if (h.read === 'missing') return { data: null, error: { code: '42P01', message: 'no table' } };
        return { data: h.rows.filter((r) => r.feature === filters.feature), error: null };
      };
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (k: string, v: unknown) => { filters[k] = v; return b; };
      b.in = (k: string, v: unknown[]) => { filters[k] = v[0]; return b; };
      b.maybeSingle = async () => answer();
      b.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => new Promise((r) => r(answer())).then(ok, no);
      return b;
    },
  }),
}));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));
vi.mock('@/lib/run-chat/ai-complete', () => ({ completeCoachTurn: h.model }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: h.stream, CHANNEL_TYPE: 'messaging', channelId: (id: string) => id, ensureAiUser: h.ensureAi, AI_USER_ID: 'aicoach' }));

const ask = async () => {
  const { POST } = await import('@/app/api/run-chat/[chatId]/ai/route');
  const res = await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ messageId: 'q' }) }), { params: Promise.resolve({ chatId: 'chat-1' }) });
  return { status: res.status, code: (await res.json()).code };
};
const on = (scope_type: string, scope_id: string, feature = 'run_chat_ai', enabled = true) => ({ feature, scope_type, scope_id, enabled });
const untouched = () => {
  for (const f of [h.stream, h.ensureAi, h.model]) expect(f).not.toHaveBeenCalled();
};
const OFF = { status: 403, code: 'run_chat_ai_off' };

beforeEach(() => {
  resetAiLockForTests();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const f of [h.stream, h.ensureAi, h.model]) f.mockClear();
  h.stream.mockReturnValue({ channel: () => ({
    watch: async () => {}, sendEvent: async () => {},
    query: async () => ({ messages: [{ id: 'q', text: '@aicoach', user: { id: h.user.athleteId } }] }),
    sendMessage: async (m: Row) => { h.sent.push(m); return { message: { id: 's' } }; },
  }) });
  Object.assign(h, { user: { athleteId: 'runner-1', isStaff: false }, rows: [], read: 'ok', noAiRead: 'ok', chatThrows: false, youth: { ids: new Set(), failed: false } });
  h.sent.length = 0;
});

describe('Run chat: assistant switch', () => {
  it('is off by default, and the site can read it', () => {
    expect(FEATURES.run_chat_ai.defaultEnabled).toBe(false);
    expect(SERVER_READ_FEATURES).not.toContain('run_chat_ai');
  });

  it.each([
    ['the runner', { athleteId: 'runner-1', isStaff: false }], ['a coach', { athleteId: 'coach-1', isStaff: true }],
    ['an admin', { athleteId: 'boss', isStaff: true, isSuperUser: true, role: 'admin' }], ['staff without a member row', { athleteId: null, email: 's@example.test', isStaff: true }],
  ])('off: 403 for %s', async (_n, user) => {
    h.user = user;
    expect(await ask()).toEqual(OFF);
    untouched();
  });

  it.each(['error', 'missing', 'throws', 'no member'] as const)('not read (%s): 403', async (read) => {
    h.rows = [on('club', '*')];
    h.read = read;
    expect(await ask()).toEqual(OFF);
    untouched();
  });

  it('a failure before the switch was read writes nothing to the chat', async () => {
    h.chatThrows = true;
    expect((await ask()).status).toBe(500);
    untouched();
  });

  it('on for the club: the turn runs', async () => {
    h.rows = [on('club', '*')];
    expect((await ask()).status).toBe(200);
    expect(h.model).toHaveBeenCalledTimes(1);
    expect(h.sent.at(-1)).toMatchObject({ text: 'the answer', asked_by: 'runner-1' });
  });

  it('on for one person: only for them', async () => {
    h.rows = [on('athlete', 'coach-1')];
    expect(await ask()).toEqual(OFF);
    h.user = { athleteId: 'coach-1', isStaff: true };
    expect((await ask()).status).toBe(200);
  });

  it('on: the youth rule still refuses', async () => {
    h.rows = [on('club', '*'), on('club', '*', 'youth_no_ai')];
    h.youth = { ids: new Set(['runner-1']), failed: false };
    expect(await ask()).toEqual({ status: 403, code: 'youth_no_ai' });
    untouched();
  });

  it.each(['error', 'throws'] as const)('on, and the youth switch itself is not read (%s): no turn, for a grown-up too', async (how) => {
    h.rows = [on('club', '*')];
    h.noAiRead = how;
    expect(await ask()).toEqual({ status: 403, code: 'youth_no_ai' });
    untouched();
  });

  it('no access to the chat: refused as before, whatever the switch says', async () => {
    h.rows = [on('club', '*')];
    h.user = { athleteId: 'somebody', isStaff: false };
    expect(await ask()).toEqual({ status: 403, code: undefined });
    untouched();
  });
});
