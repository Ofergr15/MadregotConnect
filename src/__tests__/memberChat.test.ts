import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/** Private messages between two members (switch native_member_chat, migration 471): the real routes over an in-memory DB. */
const [ANA, BEN, KID, YOUNG, NODATE, OUT, WAITING, TESTER, COACH, OFF] = Array.from({ length: 10 }, uid);
type C = { athleteId: string; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string };
let caller: C | null;
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () =>
  caller ? { denied: null, caller } : { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: null } }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string | null;
let no473: boolean;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let on: string[] | 'club' | 'not read';
vi.mock('@/lib/features/server', () => {
  const read = async (keys: string[]) => ({ failed: on === 'not read', rows: on === 'not read' ? [] : keys.includes('native_member_chat')
    ? (on === 'club' ? [{ feature: 'native_member_chat', scope_type: 'club', scope_id: '*', enabled: true }] : on.map((id) => ({ feature: 'native_member_chat', scope_type: 'athlete', scope_id: id, enabled: true }))) : [] });
  return { readEnablementRows: read, readClubEnablementRows: read };
});
const pushed: Array<Record<string, unknown>> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: Record<string, unknown>) => { pushed.push(o); } }));

const list = (await import('@/app/api/member-chat/route')).GET;
const people = (await import('@/app/api/member-chat/people/route')).GET;
const { GET: open, POST: send } = await import('@/app/api/member-chat/messages/route');
const read = (await import('@/app/api/member-chat/read/route')).POST;
const { clearYouthCache } = await import('@/lib/youth/world');
const { readSaid } = await import('@/lib/moderation/said');

const out = async (r: Response) => ({ status: r.status, body: await r.json() });
const as = (athleteId: string, more: Partial<C> = {}) => { caller = { athleteId, isStaff: athleteId === COACH, isSuperUser: false, ...more }; };
const url = 'http://x/api/member-chat';
const post = (b: object) => new Request(url, { method: 'POST', body: JSON.stringify(b) });
const write = (athleteId: string, text: string, id?: string) => send(post({ athleteId, text, id })).then(out);
const thread = (id: string, q = '') => open(new Request(`${url}/messages?athleteId=${id}${q}`)).then(out);
const chats = () => list(new Request(url)).then(out);
const names = async () => ((await people(new Request(url)).then(out)).body.people as { athleteId: string }[]).map((p) => p.athleteId);
const block = (who: string, whom: string) => db.tables.athlete_blocks.push({ blocker_athlete_id: who, blocked_athlete_id: whom });

let clock = 0;
beforeEach(() => {
  clearYouthCache(); pushed.length = 0; on = 'club'; broken = null; no473 = false; clock = Date.now() - 1000; as(ANA);
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'group_id', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'is_youth', 'birth_date', 'is_test_account', 'discoverable', 'notification_prefs'],
      groups: ['id', 'name'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      member_messages: ['id', 'pair_key', 'sender_id', 'recipient_id', 'body', 'held', 'read_at', 'delivered_at', 'created_at'],
    },
    unique: { member_messages: [['id']] },
    defaults: { member_messages: () => ({ id: uid(), read_at: null, delivered_at: null, created_at: new Date((clock += 1)).toISOString() }) },
    fail: (q) => (no473 && JSON.stringify([q.columns, q.filters, q.payload]).includes('delivered_at') ? { code: '42703', message: 'column member_messages.delivered_at does not exist' } : q.table === broken ? { code: '57014', message: 'timed out' } : null),
  });
  // member_chat_inbox itself is SQL; this is the same answer over the rows here.
  (db.client as any).rpc = async (_n: string, { p_me }: { p_me: string }) => {
    const last = new Map<string, any>();
    for (const m of db.tables.member_messages as any[]) {
      if (m.sender_id !== p_me && (m.recipient_id !== p_me || m.held)) continue;
      const other_id = m.sender_id === p_me ? m.recipient_id : m.sender_id;
      const unread = (last.get(other_id)?.unread ?? 0) + (m.recipient_id === p_me && !m.read_at ? 1 : 0);
      last.set(other_id, { other_id, last_body: m.body, last_sender: m.sender_id, last_at: m.created_at, unread });
    }
    return { data: [...last.values()], error: null };
  };
  const p = (id: string, name: string, more: object = {}) => ({ id, name, email: `${id}@x`, avatar_url: null, group_id: 'g1', status: 'active', approved: true, role: 'runner', extra_roles: [], is_academy: false, is_youth: false, birth_date: '1985-01-01', is_test_account: false, discoverable: true, ...more });
  db.tables.groups.push({ id: 'g1', name: 'דבוקה 1' });
  db.tables.athletes.push(p(ANA, 'Ana'), p(BEN, 'Ben'), p(KID, 'Kid', { is_youth: true, birth_date: '2010-01-01' }), p(YOUNG, 'Young', { birth_date: '2009-01-01' }),
    p(NODATE, 'NoDate', { birth_date: null }), p(OUT, 'Out', { status: 'removed' }), p(WAITING, 'Waiting', { approved: false }), p(TESTER, 'Tester', { is_test_account: true }),
    p(COACH, 'Coach', { role: 'coach' }), p(OFF, 'Off'));
});

describe('opening a conversation and writing', () => {
  it('a runner writes to a runner; it arrives, is unread, is answered', async () => {
    expect((await thread(BEN)).body).toMatchObject({ athleteId: BEN, name: 'Ben', pack: 'דבוקה 1', blocked: false, messages: [], hasMore: false });
    expect(await write(BEN, ' היי ')).toMatchObject({ status: 201, body: { message: { mine: true, text: 'היי' } } });
    expect(pushed).toMatchObject([{ athleteId: BEN, kind: 'member_message', actorAthleteId: ANA, category: 'teammates' }]);
    expect(pushed[0]).not.toHaveProperty('orCategory');
    as(BEN);
    expect((await chats()).body.chats).toMatchObject([{ athleteId: ANA, lastText: 'היי', lastMine: false, unread: 1 }]);
    const { messages } = (await thread(ANA)).body;
    expect(messages).toMatchObject([{ mine: false, text: 'היי' }]);
    expect(await read(post({ athleteId: ANA, upTo: messages[0].at })).then(out)).toMatchObject({ status: 200 });
    expect((await chats()).body.chats[0].unread).toBe(0);
    await write(ANA, 'שלום');
    as(ANA);
    expect((await thread(BEN)).body.messages.map((m: any) => [m.mine, m.text])).toEqual([[true, 'היי'], [false, 'שלום']]);
  });

  it('nobody else reads it: not a third member, not staff, not through view-as', async () => {
    await write(BEN, 'סוד');
    as(COACH);
    expect((await chats()).body.chats).toEqual([]);
    expect((await thread(BEN)).body.messages).toEqual([]);
    as(ANA, { viewingAsBy: 'admin' });
    for (const r of [await chats(), await thread(BEN), await write(BEN, 'x')]) expect(r).toMatchObject({ status: 403, body: { code: 'view_as' } });
    caller = null;
    expect((await chats()).status).toBe(401);
  });

  it('a retry with the same id is one message and one push', async () => {
    const id = uid();
    await write(BEN, 'פעם', id);
    expect((await write(BEN, 'פעם', id)).body.message.id).toBe(id);
    expect(db.tables.member_messages).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });

  it('a coach who turned the teammates pushes off by default still hears it', async () => {
    await write(COACH, 'שאלה');
    expect(pushed).toMatchObject([{ athleteId: COACH, category: 'teammates', orCategory: 'coach' }]);
  });

  it('empty, too long, to oneself, too many', async () => {
    expect((await write(BEN, '  ')).body.code).toBe('empty');
    expect((await write(BEN, 'x'.repeat(2001))).body.code).toBe('too_long');
    expect((await write(ANA, 'x')).body.code).toBe('bad_request');
    for (let i = 0; i < 20; i++) expect((await write(BEN, `${i}`)).status).toBe(201);
    expect(await write(BEN, 'עוד')).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
  });

  it('pages back without losing any', async () => {
    for (let i = 0; i < 60; i++) db.tables.member_messages.push({ id: uid(), pair_key: [ANA, BEN].sort().join(':'), sender_id: BEN, recipient_id: ANA, body: `${i}`, held: false, read_at: null, created_at: new Date(1e12 + i * 1000).toISOString() });
    const last = (await thread(BEN)).body;
    expect([last.messages.length, last.hasMore, last.messages[49].text]).toEqual([50, true, '59']);
    const first = (await thread(BEN, `&before=${last.messages[0].at}`)).body;
    expect([first.messages.length, first.hasMore, first.messages[9].text]).toEqual([10, false, '9']);
  });
});

describe('the ticks of the sender', () => {
  const tick = async () => { as(ANA); return (await thread(BEN)).body.messages.at(-1).receipt; };
  const reads = async () => { as(BEN); const at = (await thread(ANA)).body.messages.at(-1).at; await read(post({ athleteId: ANA, upTo: at })); };

  it('sent, then delivered when their app fetched the list, then read', async () => {
    expect((await write(BEN, 'היי')).body.message.receipt).toBe('sent');
    expect(await tick()).toBe('sent');
    as(BEN); await chats();
    expect(await tick()).toBe('delivered');
    await reads();
    expect(await tick()).toBe('read');
  });
  it('opening the conversation delivers too, and the other side gets no receipt on what is not theirs', async () => {
    await write(BEN, 'היי'); as(BEN);
    expect((await thread(ANA)).body.messages[0]).not.toHaveProperty('receipt');
    expect(await tick()).toBe('delivered');
  });
  it('whoever was blocked sees one tick, also after the block is undone and the other one looks', async () => {
    block(BEN, ANA); await write(BEN, 'שומע?');
    as(BEN); await chats(); await thread(ANA);
    await read(post({ athleteId: ANA, upTo: new Date(Date.now() + 60_000).toISOString() }));
    db.tables.athlete_blocks.length = 0; await chats(); await thread(ANA);
    expect(await tick()).toBe('sent');
    expect(db.tables.member_messages).toMatchObject([{ held: true, read_at: null, delivered_at: null }]);
  });
  it('whoever blocked does not deliver by looking', async () => {
    await write(BEN, 'היי'); block(BEN, ANA);
    as(BEN); await chats(); await thread(ANA);
    expect(await tick()).toBe('sent');
  });
  it('read receipts off, on either side: a reading is not told', async () => {
    await write(BEN, 'היי'); await reads();
    for (const who of [ANA, BEN]) {
      const row = db.tables.athletes.find((a: any) => a.id === who) as any;
      row.notification_prefs = { readReceipts: false };
      expect(await tick()).toBe('delivered');
      row.notification_prefs = null;
    }
    expect(await tick()).toBe('read');
  });
  it('before migration 473: sent and read, and everything still works', async () => {
    no473 = true;
    db.tables.member_messages.push({ id: uid(), pair_key: [ANA, BEN].sort().join(':'), sender_id: ANA, recipient_id: BEN, body: 'היי', held: false, read_at: null, created_at: new Date().toISOString() });
    as(BEN); expect((await chats()).status).toBe(200);
    expect(await tick()).toBe('sent');
    await reads();
    expect(await tick()).toBe('read');
  });
});

describe('who may', () => {
  it('lists members only: nobody under 21 or of unknown age, removed, waiting, or a test account', async () => {
    expect((await names()).sort()).toEqual([BEN, COACH, OFF].sort());
    for (const id of [KID, YOUNG, NODATE, OUT, WAITING, TESTER]) {
      expect(await write(id, 'x')).toMatchObject({ status: 404 });
      expect((await thread(id)).status).toBe(404);
    }
    expect(db.tables.member_messages).toHaveLength(0);
  });
  it('staff do not reach an under-21 here either', async () => {
    as(COACH);
    expect(await names()).not.toContain(KID);
    expect((await write(KID, 'x')).status).toBe(404);
  });
  it('and none of them may themselves', async () => {
    for (const [id, code] of [[KID, 'under_21'], [YOUNG, 'under_21'], [NODATE, 'birth_date_needed'], [OUT, 'not_member'], [WAITING, 'not_member']]) {
      as(id);
      for (const r of [await chats(), await write(BEN, 'x'), await people(new Request(url)).then(out)]) expect(r).toMatchObject({ status: 403, body: { code } });
    }
    as(TESTER);
    expect(await names()).toEqual([]);
    expect((await write(BEN, 'x')).status).toBe(404);
  });
  it('the switch counts for both people', async () => {
    on = [ANA, BEN];
    expect(await names()).toEqual([BEN]);
    expect((await write(OFF, 'x')).status).toBe(404);
    as(OFF);
    expect(await chats()).toMatchObject({ status: 404, body: { code: 'feature_off' } });
  });
});

describe('block and report', () => {
  it('whoever blocked cannot write until they undo it, and does not see the conversation in the list', async () => {
    await write(BEN, 'א'); block(ANA, BEN);
    expect(await write(BEN, 'ב')).toMatchObject({ status: 409, body: { code: 'blocked' } });
    expect((await chats()).body.chats).toEqual([]);
    expect(await names()).not.toContain(BEN);
    expect((await thread(BEN)).body).toMatchObject({ blocked: true, messages: [{ text: 'א' }] });
  });
  it('whoever was blocked is not told, and nothing arrives, also after the block is undone', async () => {
    block(BEN, ANA);
    expect((await write(BEN, 'שומע?')).status).toBe(201);
    expect((await thread(BEN)).body).toMatchObject({ blocked: false, messages: [{ text: 'שומע?' }] });
    expect(pushed).toEqual([]);
    db.tables.athlete_blocks.length = 0; as(BEN);
    expect((await chats()).body.chats).toEqual([]);
    expect((await thread(ANA)).body.messages).toEqual([]);
  });
  it('only the recipient can report a message, with the words from the table', async () => {
    const { id } = (await write(BEN, 'מילים')).body.message;
    const said = (who: string) => readSaid(db.client as never, () => { throw new Error('no Stream'); }, 'member_message', id, who);
    expect(await said(BEN)).toMatchObject({ text: 'מילים', author: ANA, from: 'server' });
    expect(await said(COACH)).toBe('not theirs');
  });
});

describe('not known is not a yes', () => {
  it('a failed read of the blocks, the people or the switch sends nothing', async () => {
    for (const t of ['athlete_blocks', 'athletes']) { broken = t; expect((await write(BEN, 'x')).status).toBe(500); }
    broken = null; on = 'not read';
    expect((await write(BEN, 'x')).status).toBe(500);
    expect(db.tables.member_messages).toHaveLength(0);
  });
  it('before the migration: 503', async () => {
    (db.client as any).rpc = async () => ({ data: null, error: { code: 'PGRST202', message: 'no function' } });
    expect(await chats()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});
