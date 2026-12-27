import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The leader presses send. When the chat did not take the message the moment stayed marked sent and the answer was a
 * 200 with `posted: false`, which the installed app shows as "נשלח לדבוקה": nobody got it, and it could not be sent again.
 */

const caller = { athleteId: 'leader-1' as string | null, isStaff: false, isSuperUser: false, viewingAsBy: null as string | null };
vi.mock('@/lib/auth/self-or-staff', () => ({ requirePackLeader: async () => ({ denied: null, caller, asLeader: true }) }));
const on = new Set<string>();
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string) => on.has(f) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const chat = new Map<string, string>();
let mode: 'ok' | 'down' | 'lost' = 'ok';
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    channel: () => ({
      sendMessage: async (m: { id?: string; text: string }) => {
        if (mode === 'down') throw new Error('timeout');
        const id = m.id ?? `auto-${chat.size}`;
        if (chat.has(id)) throw new Error('message with this id already exists');
        chat.set(id, m.text);
        if (mode === 'lost') { mode = 'down'; throw new Error('timeout'); }
      },
    }),
    getMessage: async (id: string) => {
      if (mode === 'down' || !chat.has(id)) throw new Error('not there');
      return { message: { id } };
    },
  }),
}));
let synced = true;
const rooms = vi.fn(async (..._a: unknown[]) => synced);
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: (...a: unknown[]) => rooms(...a) }));
const { POST } = await import('@/app/api/packs/[id]/moments/[mid]/send/route');

let undoFails = 0;
const row = () => db.tables.pack_moments[0];
const send = async () => {
  const r = await POST(new Request('https://x.test', { method: 'POST' }), { params: Promise.resolve({ id: 'g2', mid: 'mo1' }) });
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  chat.clear(); mode = 'ok'; synced = true; rooms.mockClear(); undoFails = 0; caller.athleteId = 'leader-1'; on.clear(); on.add('native_pack_chat');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: { pack_moments: ['id', 'pack_id', 'kind', 'body', 'send_at', 'sent_at', 'sent_by', 'ready_by'],
      athletes: ['id', 'role', 'extra_roles', 'is_youth', 'birth_date'] }, // who is under 21
    fail: (q) => (q.op === 'update' && (q.payload as { sent_at?: unknown })?.sent_at === null && undoFails-- > 0 ? { message: 'down' } : null),
  });
  db.tables.pack_moments.push({ id: 'mo1', pack_id: 'g2', kind: 'reminder', body: 'מחר 05:30', send_at: null, sent_at: null, sent_by: null, ready_by: null });
});

describe('sending a moment to the pack', () => {
  it('posted: marked sent, and a second press sends nothing more', async () => {
    const first = await send();
    expect(first).toMatchObject({ status: 200, body: { posted: true, moment: { id: 'mo1' } } });
    expect(first.body.moment.sentAt).toBeTruthy();
    expect(await send()).toMatchObject({ status: 200, body: { alreadySent: true } });
    expect([...chat.values()]).toEqual(['מחר 05:30']);
  });

  it('not posted: an error in words, never a 200 or a 409, and it can be sent again', async () => {
    mode = 'down';
    const r = await send();
    expect(r).toMatchObject({ status: 502, body: { code: 'not_posted', posted: false } });
    expect(r.body.error).toMatch(/לא נשלחה/);
    expect(row()).toMatchObject({ sent_at: null, sent_by: null });
    mode = 'ok';
    expect(await send()).toMatchObject({ status: 200, body: { posted: true } });
    expect(row().sent_at).toBeTruthy();
    expect(chat.size).toBe(1);
  });

  it('the chat took it and its answer was lost: the next press finds it and does not post it twice', async () => {
    mode = 'lost';
    expect((await send()).status).toBe(502);
    mode = 'ok';
    expect(await send()).toMatchObject({ status: 200, body: { posted: true } });
    expect(chat.size).toBe(1);
  });

  it('an account with no runner, or an empty message: says why, and stays unsent', async () => {
    caller.athleteId = null;
    expect(await send()).toMatchObject({ status: 422, body: { code: 'no_sender', posted: false } });
    expect(row().sent_at).toBeNull();
    caller.athleteId = 'leader-1'; row().body = ' ';
    expect(await send()).toMatchObject({ status: 422, body: { code: 'empty', posted: false } });
    expect(row().sent_at).toBeNull();
    expect(chat.size).toBe(0);
  });

  it('the pack chat is off: refused in words, nothing sent or claimed, and it can be sent once the chat is on', async () => {
    on.clear();
    const r = await send();
    expect(r).toMatchObject({ status: 422, body: { code: 'chat_off', posted: false } });
    expect(r.body.error).toMatch(/לא נשלחה/);
    expect(row()).toMatchObject({ sent_at: null, sent_by: null });
    expect(chat.size).toBe(0);
    on.add('academy_pack_chat'); // the academy's door to the same chat
    expect(await send()).toMatchObject({ status: 200, body: { posted: true } });
    on.clear();
    expect(await send()).toMatchObject({ status: 200, body: { alreadySent: true } });
    db.tables.pack_moments.length = 0;
    expect((await send()).status).toBe(404);
  });

  it('the room is put right first; not known who is in it: nothing is posted, and it can be sent again', async () => {
    synced = false;
    expect(await send()).toMatchObject({ status: 502, body: { code: 'not_posted', posted: false } });
    expect(rooms).toHaveBeenCalledWith(db.client, ['g2'], { createdBy: 'leader-1' });
    expect(chat.size).toBe(0);
    expect(row()).toMatchObject({ sent_at: null, sent_by: null });
    synced = true;
    expect(await send()).toMatchObject({ status: 200, body: { posted: true } });
    row().sent_at = null; row().body = ' '; on.clear(); rooms.mockClear();
    expect((await send()).body.code).toBe('chat_off');
    expect(rooms).not.toHaveBeenCalled();
  });

  it('gives the claim back on the second try when the first failed', async () => {
    mode = 'down'; undoFails = 1;
    expect((await send()).status).toBe(502);
    expect(row().sent_at).toBeNull();
  });
});
