// POST /api/run-chat/[chatId]/ai: what one turn hands to the model. The real route; Stream, the DB and the model are fakes,
// and the model's fake keeps exactly what it was given.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoachTool } from '@/lib/run-chat/ai-complete';
import { resetAiLockForTests } from '@/lib/run-chat/ai-lock';

type Turn = { system: string; messages: Array<{ role: string; content: string }>; tools: CoachTool[] };
const h = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  chatMessages: [] as Array<Record<string, unknown>>,
  replies: [] as Array<Record<string, unknown>>,
  sent: [] as Array<Record<string, unknown>>,
  reads: [] as string[],
  turns: [] as unknown[],
}));

vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      h.reads.push(table);
      const data = table === 'run_chats'
        ? { id: 'chat-1', activity_id: 'act-1', athlete_id: 'runner-1', coach_id: 'coach-1', planned_text: 'the plan', planned_workout: null }
        : { id: 'act-1', activity_name: 'Morning run', start_time: '2026-12-01T06:00:00Z', distance: 10000, duration: 3000, laps: [] };
      const b: Record<string, unknown> = {};
      for (const k of ['select', 'eq']) b[k] = () => b;
      b.maybeSingle = async () => ({ data, error: null });
      return b;
    },
  }),
}));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/youth/flag-guard', () => ({ youthGuardOn: async () => false }));
vi.mock('@/lib/run-chat/ai-complete', () => ({ completeCoachTurn: async (t: unknown) => { h.turns.push(t); return 'the new answer'; } }));
vi.mock('@/lib/stream/server', () => ({
  getStreamServerClient: () => ({
    getMessage: async (id: string) => {
      const message = [...h.chatMessages, ...h.replies].find((m) => m.id === id);
      if (!message) throw new Error('no such message');
      return { message };
    },
    channel: () => ({
      watch: async () => {},
      query: async () => ({ messages: h.chatMessages }),
      sendMessage: async (m: Record<string, unknown>) => { h.sent.push(m); return { message: { id: 's1' } }; },
      sendEvent: async () => {},
      getClient: () => ({ updateMessage: async () => {} }),
    }),
  }),
  CHANNEL_TYPE: 'messaging', channelId: (id: string) => id, ensureAiUser: async () => {}, AI_USER_ID: 'aicoach',
}));

const say = (id: string, from: string, text: string, extra: Record<string, unknown> = {}) => ({ id, text, user: { id: from, name: `${from} name` }, ...extra });
const RUNNER = { athleteId: 'runner-1', email: 'runner@example.test', isStaff: false };
const COACH = { athleteId: 'coach-1', email: 'coach@example.test', isStaff: true };
const ask = async (messageId?: string) => {
  const { POST } = await import('@/app/api/run-chat/[chatId]/ai/route');
  const res = await POST(new Request('http://x/api/run-chat/chat-1/ai', { method: 'POST', body: JSON.stringify({ messageId }) }), { params: Promise.resolve({ chatId: 'chat-1' }) });
  return { status: res.status, body: await res.json() };
};
const turn = () => h.turns[0] as Turn;
const words = () => turn().messages.map((m) => m.content).join('\n');

beforeEach(() => {
  resetAiLockForTests();   // the real lock
  h.replies = [];
  h.user = RUNNER;
  h.sent.length = 0; h.reads.length = 0; h.turns.length = 0;
  h.chatMessages = [
    say('m0', 'aicoach', 'seeded plan card'),
    say('m1', 'coach-1', 'coach private words'),
    say('m2', 'runner-1', 'my first question @aicoach'),
    say('m3', 'aicoach', 'answer to the runner', { asked_by: 'runner-1' }),
    say('m4', 'coach-1', 'coach question @aicoach'),
    say('m5', 'aicoach', 'answer to the coach, quoting', { asked_by: 'coach-1' }),
    say('m6', 'aicoach', 'an old answer with no mark'),
    say('m7', 'runner-1', 'and my second one @aicoach'),
  ];
});

describe('run-chat AI: only the words of whoever asks', () => {
  it("the runner's turn: their messages and the answers given to them, in order, and nothing else", async () => {
    expect((await ask('m7')).status).toBe(200);
    expect(turn().messages).toEqual([
      { role: 'user', content: '[הרץ]: my first question @aicoach' },
      { role: 'assistant', content: 'answer to the runner' },
      { role: 'user', content: '[הרץ]: and my second one @aicoach' },
    ]);
    expect(JSON.stringify(turn())).not.toMatch(/coach private|coach question|quoting|old answer|seeded|coach-1/);
  });

  it("the coach's turn: the coach's words only", async () => {
    h.user = COACH;
    await ask('m4');
    expect(words()).toContain('[המאמן]: coach question');
    expect(words()).toContain('quoting');
    expect(words()).not.toMatch(/my first|my second|answer to the runner|old answer|seeded/);
  });

  it('another member of the staff who wrote nothing here: none of the chat goes', async () => {
    h.user = { athleteId: 'coach-2', email: 'c2@example.test', isStaff: true };
    await ask();
    expect(turn().messages).toHaveLength(1);
    expect(words()).not.toMatch(/coach|my first|my second|answer/);
  });

  it('a tagged member: the name is taken out of the question, the AI tag stays', async () => {
    h.chatMessages = [say('m1', 'runner-1', '@Someone Fixture @מאמן AI how was it, @Someone Fixture?', {
      mentioned_users: [{ id: 'coach-2', name: 'Someone' }, { id: 'coach-1', name: 'Someone Fixture · מאמן' }, { id: 'aicoach', name: 'מאמן AI' }],
    })];
    await ask('m1');
    expect(turn().messages[0].content).toBe('[הרץ]: @member @מאמן AI how was it, @member?');
  });

  it('the answer is marked with who asked', async () => {
    await ask('m7');
    expect(h.sent.find((m) => m.text === 'the new answer')).toMatchObject({ user_id: 'aicoach', asked_by: 'runner-1' });
  });

  it("somebody else's question, seen by this person's phone: no turn and nothing written", async () => {
    expect((await ask('m4')).body).toEqual({ ok: true, deduped: true });
    expect(h.turns).toHaveLength(0);
    expect(h.sent).toHaveLength(0);
  });

  it("another person's screen posts the question first: the asker's own request is still answered, once", async () => {
    h.user = COACH;
    expect((await ask('m7')).body).toEqual({ ok: true, deduped: true });
    expect(h.turns).toHaveLength(0);
    h.user = RUNNER;
    expect((await ask('m7')).body).toEqual({ ok: true });
    expect(h.turns).toHaveLength(1);
    expect(words()).toContain('and my second one');
    expect((await ask('m7')).body).toEqual({ ok: true, deduped: true });
    expect(h.turns).toHaveLength(1);
  });

  it('the same for a question in a thread, which is not among the messages read', async () => {
    h.replies = [say('r1', 'runner-1', 'in a thread @aicoach', { parent_id: 'm1' })];
    h.user = COACH;
    expect((await ask('r1')).body).toEqual({ ok: true, deduped: true });
    h.user = RUNNER;
    expect((await ask('r1')).body).toEqual({ ok: true });
    expect(h.turns).toHaveLength(1);
  });
});

describe('run-chat AI: a question asked in a thread', () => {
  const HERE = { parent_id: 'm1', cid: 'messaging:act-1' };
  it('is what the model answers: last, and the asker\'s words only', async () => {
    h.replies = [say('r0', 'coach-1', 'coach reply in the thread', HERE), say('r1', 'runner-1', 'in a thread @aicoach', HERE)];
    await ask('r1');
    expect(turn().messages.at(-1)).toEqual({ role: 'user', content: '[הרץ]: and my second one @aicoach\n[הרץ]: in a thread @aicoach' });
    expect(words()).not.toMatch(/coach reply|coach private|coach question/);
  });

  it('the name of a tagged member is taken out of it too', async () => {
    h.replies = [say('r1', 'runner-1', '@Someone in a thread', { ...HERE, mentioned_users: [{ id: 'coach-2', name: 'Someone' }] })];
    await ask('r1');
    expect(words()).toContain('@member in a thread');
    expect(words()).not.toContain('Someone');
  });

  it.each([
    ['of another chat', { cid: 'messaging:act-2' }], ['of another kind of chat', { cid: 'team:act-1' }], ['that does not say of which chat', { cid: undefined }],
    ['that was deleted', { deleted_at: '2026-12-01T00:00:00Z' }], ['marked as deleted', { type: 'deleted' }],
  ])('a message %s: none of its words', async (_n, over) => {
    h.replies = [say('r1', 'runner-1', 'words from elsewhere', { ...HERE, ...over })];
    await ask('r1');
    expect(h.turns).toHaveLength(1);
    expect(JSON.stringify(turn())).not.toContain('words from elsewhere');
  });

  it("somebody else's question in the thread: no turn", async () => {
    h.replies = [say('r1', 'coach-1', 'coach asks in the thread', HERE)];
    await ask('r1');
    expect(h.turns).toHaveLength(0);
  });

  it('a question that is in the chat itself is there once', async () => {
    await ask('m7');
    expect(words().split('and my second one')).toHaveLength(2);
  });
});

describe('run-chat AI: only the run data of whoever asks', () => {
  it('the runner: all the run tools, as before', async () => {
    await ask('m7');
    expect(turn().tools.map((t) => t.name)).toEqual([
      'get_current_date', 'get_activity_details', 'analyze_activity_laps', 'get_planned_workout', 'analyze_activity_workout',
      'get_activity_gpx', 'get_recent_runs', 'search_run_history', 'compare_runs', 'find_similar_workouts',
    ]);
    expect(turn().system).not.toContain('not the runner');
    expect(await turn().tools[1].run({})).toContain('Morning run');
  });

  it("the coach on a runner's chat: no tool that reads the runner's runs or plan, and the model is told so", async () => {
    h.user = COACH;
    await ask('m4');
    expect(turn().tools.map((t) => t.name)).toEqual(['get_current_date']);
    expect(turn().system).toContain('not the runner');
    expect(h.reads).not.toContain('athlete_activities');
  });
});
