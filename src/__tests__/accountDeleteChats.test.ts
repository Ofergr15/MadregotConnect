// A deleted member's chat messages (lib/account/chat-erase): only theirs, counted before written, repeatable.
// The real code against an in-memory DB and a fake Stream. FIXTURE only, nothing leaves the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { channelsKey, closeChats, eraseChatMessages, listChannels, tokenIssuedAt } from '@/lib/account/chat-erase';
import { FORMER_MEMBER } from '@/lib/account/leftovers';
import { ERASED_MESSAGE } from '@/lib/chat/erased';
import { chatPhotoAttachment } from '@/lib/group-chat/photos';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const GROUP = '33333333-3333-4333-8333-333333333333';
const PHOTO = '44444444-4444-4444-8444-444444444444';
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'email', 'status', 'strava_auth', 'garmin_auth', 'strava_athlete_id', 'academy_intake'],
  run_meetup_messages: ['id', 'meetup_id', 'athlete_id', 'body', 'kind'],
  workout_shares: ['id', 'from_athlete', 'to_athlete', 'message'],
  member_messages: ['id', 'sender_id', 'recipient_id', 'body'],
  ai_coach_messages: ['id', 'athlete_id', 'role', 'content'],
  group_chat_message_audit: ['id', 'message_id', 'author_athlete_id', 'actor_athlete_id', 'old_text', 'new_text'],
  workout_feedback_messages: ['id', 'athlete_id', 'body'],
  app_settings: ['key', 'value', 'updated_at'],
};

let db: ReturnType<typeof createMemoryDb>;
let removed: string[];
let uploadsGone: string[];
let uploadRefused: number | null;
type Msg = { id: string; cid: string; type?: string; text: string; attachments: unknown[]; user: { id: string }; deleted_at?: string };
let msgs: Msg[];
/** Chats besides those of `msgs`. */
let channels: () => Array<{ cid: string; created_at: string }> = () => [];
/** cid → who is in it. */
let members: Record<string, string[]> = {};
let stream: ReturnType<typeof fakeStream>;

function fakeStream(o: { leak?: boolean; failOn?: string; down?: boolean; stale?: boolean; noUser?: boolean; status?: number | null; photoSearch?: number; keepId?: string; noUnset?: boolean; stuckIn?: string } = {}) {
  const calls: string[] = [];
  const no = (text: string, status: number | null, code = 0) => Object.assign(new Error(text), status ? { status, code, response: { status } } : {});
  const profiles: Record<string, Record<string, unknown>> = { [ME]: { name: 'Dana · רץ', image: 'x' }, [OTHER]: { name: 'Gil · רץ', image: 'y' } };
  const drop = (kind: string, cid: string) => async (url: string) => { if (uploadRefused) throw no('refused', uploadRefused); uploadsGone.push(`${kind} ${cid} ${new URL(url).pathname}`); };
  return {
    calls, profiles,
    queryChannelsRequest: async (f: { created_at?: { $gte: string }; members?: { $in: string[] } }, _s: unknown, p: { limit: number; offset: number }) => {
      if (o.down) throw no('stream is down', 503);
      if (p.limit > 30 || p.offset > 1000) throw no('limit', 400);
      if (f.members && (f.members.$in.length !== 1 || !f.members.$in[0])) throw no('members of nobody', 400);
      const isIn = (cid: string) => !f.members || (members[cid] ?? []).includes(f.members.$in[0]);
      const all = [...channels(), ...msgs.map((m) => ({ cid: m.cid, created_at: '2026-06-01T00:00:00Z' }))];
      const seen = new Set<string>();   // the first of each cid; looking it up in the list itself took seconds with 2,400 chats
      const once = all.filter((x) => { if (seen.has(x.cid)) return false; seen.add(x.cid); return true; });
      return once.filter((x) => isIn(x.cid) && (!f.created_at || x.created_at >= f.created_at.$gte))
        .sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(p.offset, p.offset + p.limit).map((channel) => ({ channel }));
    },
    channel: (type: string, id: string) => ({ deleteImage: drop('image', `${type}:${id}`), deleteFile: drop('file', `${type}:${id}`), removeMembers: async (ids: string[]) => {
      const cid = `${type}:${id}`;
      calls.push(`out of ${cid}: ${ids.join()}`);
      if (o.stuckIn === cid) throw no('refused', o.status ?? 403);
      members[cid] = members[cid].filter((x) => !ids.includes(x));
    } }),
    search: async (c: { cid?: string | { $in: string[] } }, f: { 'user.id'?: { $eq: string } }, p: { limit: number; next?: string }) => {
      if (o.down) throw no('stream is down', 503);
      // Like Stream: 500 channels at most, and not a word about the rest.
      const reach = (typeof c.cid === 'string' ? [c.cid] : c.cid?.$in ?? [...new Set([...channels().map((x) => x.cid), ...msgs.map((m) => m.cid)])]).slice(0, 500);
      const inside = (m: Msg) => reach.includes(m.cid);
      if (!f['user.id']) {
        if (o.photoSearch) throw no('no photo search', o.photoSearch);
        return { results: msgs.filter((m) => inside(m) && m.type !== 'deleted' && m.attachments.length).map((m) => ({ message: { ...m } })) };
      }
      const author = f['user.id'].$eq;
      const all = msgs.map((m) => (o.stale ? { ...m, type: undefined, deleted_at: undefined } : m)).filter((m) => inside(m) && m.type !== 'deleted' && (o.leak || m.user.id === author));
      const from = Number(p.next || 0);
      const results = all.slice(from, from + p.limit).map((m) => ({ message: { ...m } }));
      return { results, next: from + p.limit < all.length ? String(from + p.limit) : undefined };
    },
    partialUpdateMessage: async (id: string, p: { set: object; unset?: string[] }, by: string) => {
      calls.push(`update ${id} by ${by}`);
      if (o.failOn === id) throw no('refused', o.status === undefined ? 429 : o.status);
      const m = msgs.find((x) => x.id === id);
      if (!m) throw no(`Message ${id} not found`, 404);
      if (m.type === 'deleted') throw no('message cannot be updated', 400);
      if (o.noUnset && p.unset) throw no('reserved field', 400);
      Object.assign(m, p.set);
      for (const k of p.unset ?? []) delete (m as unknown as Record<string, unknown>)[k];
    },
    getMessage: async (id: string) => { if (o.down) throw no('stream is down', 503); return { message: { ...msgs.find((x) => x.id === id)! } }; },
    deleteMessage: async (id: string) => { calls.push(`delete ${id}`); if (o.keepId === id) throw no('refused', o.status === undefined ? 429 : o.status); Object.assign(msgs.find((x) => x.id === id)!, { type: 'deleted', deleted_at: 'now' }); },
    revokeUserToken: async (id: string) => { calls.push(`tokens of ${id}`); if (o.down) throw no('stream is down', 503); if (o.noUser) throw no('never created', 404, 16); },
    partialUpdateUser: async (u: { id: string; set: object; unset: string[] }) => { if (o.down) throw no('stream is down', 503); if (o.noUser) throw no(`UpdateUsersPartial failed with error: "user ${u.id} was never created"`, 404, 16); Object.assign(profiles[u.id], u.set); for (const k of u.unset) delete profiles[u.id][k]; },
  };
}
const erase = (opts: { write: boolean; budgetMs?: number } = { write: true }) => eraseChatMessages(db.client as never, () => stream as never, ME, opts);
const t = () => db.tables;
const mine = (id: string, over: Partial<Msg> = {}): Msg => ({ id, cid: `messaging:run-${id}`, text: `words ${id}`, attachments: [], user: { id: ME }, ...over });
const others = () => JSON.stringify([
  ...['run_meetup_messages', 'workout_shares', 'ai_coach_messages', 'group_chat_message_audit'].map((n) => t()[n].filter((r) => ![r.athlete_id, r.from_athlete, r.author_athlete_id].includes(ME))),
  t().workout_feedback_messages, msgs.filter((m) => m.user.id !== ME), stream.profiles[OTHER],
]);
const log = vi.spyOn(console, 'log');
const errors = vi.spyOn(console, 'error');
const photo = `photo ${GROUP}/${PHOTO}`;

afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  log.mockReset().mockImplementation(() => {});
  errors.mockReset().mockImplementation(() => {});
  members = {}; channels = () => []; removed = []; uploadsGone = []; uploadRefused = null;
  db = createMemoryDb({ schema: SCHEMA });
  (db.client as any).storage = { from: (b: string) => ({ remove: async (p: string[]) => { removed.push(...p.map((x) => `${b}/${x}`)); return { error: null }; } }) };
  t().run_meetup_messages.push(
    { id: 'm1', athlete_id: ME, body: 'see you at six', kind: 'user' }, { id: 'm2', athlete_id: ME, body: 'השעה השתנתה: 18:00 ← 19:00', kind: 'system' },
    { id: 'm3', athlete_id: OTHER, body: 'Dana is late', kind: 'user' });
  t().workout_shares.push({ id: 's1', from_athlete: ME, to_athlete: OTHER, message: 'try this' }, { id: 's2', from_athlete: ME, to_athlete: OTHER, message: null }, { id: 's3', from_athlete: OTHER, to_athlete: ME, message: 'for you' });
  t().member_messages.push({ id: 'p1', sender_id: ME, recipient_id: OTHER, body: 'just us' }, { id: 'p2', sender_id: OTHER, recipient_id: ME, body: 'sure' });
  t().ai_coach_messages.push({ id: 'i1', athlete_id: ME, role: 'user', content: 'my knee' }, { id: 'i2', athlete_id: ME, role: 'assistant', content: 'rest it' }, { id: 'i3', athlete_id: OTHER, role: 'user', content: 'hi' });
  t().group_chat_message_audit.push({ id: 'a1', message_id: 'g', author_athlete_id: ME, actor_athlete_id: OTHER, old_text: 'old', new_text: null }, { id: 'a2', message_id: 'h', author_athlete_id: OTHER, actor_athlete_id: ME, old_text: 'keep', new_text: 'keep2' });
  t().workout_feedback_messages.push({ id: 'f1', athlete_id: ME, body: 'to my coach' });
  msgs = [
    mine('r1'), mine('g1', { cid: `messaging:academy-pack-${GROUP}`, attachments: [chatPhotoAttachment(GROUP, PHOTO, 1, 1)] }), mine('t1', { cid: `messaging:academy-${ME}` }),
    { id: 'o1', cid: 'messaging:run-1', text: 'theirs', attachments: [], user: { id: OTHER } },
  ];
  members = { 'messaging:run-r1': [ME, OTHER], 'messaging:run-1': [OTHER], 'messaging:quiet': [OTHER, ME] };
  stream = fakeStream();
});

describe('eraseChatMessages', () => {
  it('replaces every message of theirs, in every chat, and touches nobody else', async () => {
    const before = others();
    const r = await erase();
    expect(r).toEqual({ found: { run_meetup_messages: 1, workout_shares: 1, member_messages: 1, ai_coach_messages: 2, group_chat_message_audit: 1, stream: 3 }, erased: 9, leftChats: 1, failed: [], left: [] });
    expect(t().run_meetup_messages.map((m) => m.body)).toEqual([ERASED_MESSAGE, 'השעה השתנתה: 18:00 ← 19:00', 'Dana is late']);
    expect(t().workout_shares.map((s) => s.message)).toEqual([ERASED_MESSAGE, null, 'for you']);
    expect(t().member_messages.map((m) => m.body)).toEqual([ERASED_MESSAGE, 'sure']);
    expect(t().ai_coach_messages.map((m) => m.content)).toEqual([ERASED_MESSAGE, ERASED_MESSAGE, 'hi']);
    expect(t().group_chat_message_audit[0]).toMatchObject({ old_text: null, new_text: null });
    for (const m of msgs.filter((x) => x.user.id === ME)) expect(m).toMatchObject({ text: ERASED_MESSAGE, attachments: [], type: 'deleted' });
    expect(stream.profiles[ME]).toEqual({ name: FORMER_MEMBER });
    expect(removed.sort()).toEqual(['full', 'medium', 'thumb'].map((s) => `group-chat-media/${GROUP}/${PHOTO}@${s}.webp`));
    expect(others()).toBe(before);
  });

  it('writes by the athlete id as well as by the row id', async () => {
    await erase();
    for (const w of db.log.filter((q) => q.op === 'update')) expect(w.filters.some((f) => f.endsWith(`=eq.${ME}`))).toBe(true);
    expect(db.log.some((q) => q.op === 'delete')).toBe(false);
  });

  it('a message Stream returns for somebody else is never touched', async () => {
    stream = fakeStream({ leak: true });
    await erase();
    expect(msgs.find((m) => m.id === 'o1')).toMatchObject({ text: 'theirs' });
    expect(stream.calls.join()).not.toContain('o1');
  });

  it('a photo path that is not this chat\'s own is not deleted', async () => {
    msgs[1].attachments = [{ ...chatPhotoAttachment(OTHER, PHOTO, 1, 1) }];
    await erase();
    expect(removed).toEqual([]);
  });

  it('write: false counts, logs, and changes nothing', async () => {
    const before = JSON.stringify([t(), msgs]);
    const r = await erase({ write: false });
    expect(r).toMatchObject({ found: { run_meetup_messages: 1, stream: 3 }, erased: 0 });
    expect(JSON.stringify([t(), msgs])).toBe(before);
    expect(stream.calls).toEqual([]);
    expect(String(log.mock.calls[0][0])).toMatch(/^\[chat-erase\] dry-run /);
  });

  it('the count is logged before the first write, with no words in it', async () => {
    log.mockImplementation(() => { expect(stream.calls).toEqual([]); expect(db.log.some((q) => q.op === 'update')).toBe(false); });
    await erase();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).not.toMatch(/see you|knee|words/);
  });

  it('a second run finds nothing and writes nothing', async () => {
    await erase();
    stream.calls.length = 0; const writes = db.log.length;
    const r = await erase();
    expect(Object.values(r.found).every((n) => n === 0)).toBe(true);
    expect(stream.calls).toEqual([]);
    expect(db.log.slice(writes).every((q) => q.op === 'select')).toBe(true);
  });

  it('many messages: all pages, all batches', async () => {
    msgs = Array.from({ length: 257 }, (_, i) => mine(`x${i}`, { cid: 'messaging:run-1' }));
    t().run_meetup_messages = Array.from({ length: 450 }, (_, i) => ({ id: `n${i}`, athlete_id: ME, body: 'hello', kind: 'user' }));
    expect(await erase()).toMatchObject({ found: { stream: 257, run_meetup_messages: 450 }, failed: [] });
    expect(msgs.every((m) => m.type === 'deleted') && t().run_meetup_messages.every((m) => m.body === ERASED_MESSAGE)).toBe(true);
  });

  it('one message fails: the rest go, it is reported, and the next run finishes it', async () => {
    stream = fakeStream({ failOn: 'r1' });
    expect((await erase()).failed).toEqual(['stream: 1 left (status 429): r1']);
    expect(msgs.filter((m) => m.type === 'deleted').map((m) => m.id)).toEqual(['g1', 't1']);
    stream = fakeStream();
    expect(await erase()).toMatchObject({ found: { stream: 1 }, failed: [] });
  });

  it('a member who never opened a chat has no Stream user: nothing failed, nothing left', async () => {
    msgs = msgs.filter((m) => m.user.id !== ME);
    stream = fakeStream({ noUser: true });
    expect(await erase()).toMatchObject({ failed: [], left: [], found: { stream: 0 } });
    expect(t().run_meetup_messages[0].body).toBe(ERASED_MESSAGE);
    stream.search = async () => { throw Object.assign(new Error('no such user'), { code: 16, status: 404, response: { status: 404 } }); };
    expect(await erase()).toMatchObject({ failed: [], left: [] });
  });

  // 403: a clear no. 500 / no answer: only this message, while the rest of Stream works.
  it.each([403, 400, 500, null])('one message is always refused (%s): the rest is finished, its id is handed back, nothing failed', async (status) => {
    stream = fakeStream({ failOn: 'r1', keepId: 'r1', status });
    for (let run = 0; run < 2; run++) expect(await erase()).toMatchObject({ failed: [], left: ['message r1'] });
    expect(msgs.filter((m) => m.type === 'deleted').map((m) => m.id)).toEqual(['g1', 't1']);
    expect(t().run_meetup_messages[0].body).toBe(ERASED_MESSAGE);
    expect(stream.profiles[ME]).toEqual({ name: FORMER_MEMBER });
  });

  it.each([429, 401])('%s is not about the message: worth trying again', async (status) => {
    stream = fakeStream({ failOn: 'r1', status });
    expect(await erase()).toMatchObject({ failed: [`stream: 1 left (status ${status}): r1`], left: [] });
    expect(stream.calls).not.toContain('delete r1');   // deleted without the edit, no later run would find it
  });

  it('the messages fail and so does the profile: Stream is down, try again', async () => {
    stream = fakeStream({ failOn: 'r1', keepId: 'r1', status: 500 });
    stream.partialUpdateUser = async () => { throw Object.assign(new Error('down'), { status: 500 }); };
    expect(await erase()).toMatchObject({ failed: ['stream: 1 left (status 500): r1'], left: [] });
  });

  it('the profile alone never stops anything', async () => {
    stream.partialUpdateUser = async () => { throw Object.assign(new Error('down'), { status: 500 }); };
    expect(await erase()).toMatchObject({ failed: [], left: ['stream profile'] });
  });

  it('many messages failing at once is a service in trouble, whatever the profile says', async () => {
    msgs = Array.from({ length: 20 }, (_, i) => mine(`x${i}`));
    stream.partialUpdateMessage = async () => { throw Object.assign(new Error('down'), { status: 500 }); };
    expect(await erase()).toMatchObject({ failed: [`stream: 20 left (status 500): ${msgs.map((m) => m.id).join(', ')}`], left: [] });
  });

  it('many messages refused for good do not stop it either', async () => {
    msgs = Array.from({ length: 20 }, (_, i) => mine(`x${i}`));
    stream.partialUpdateMessage = async () => { throw Object.assign(new Error('not allowed'), { status: 403 }); };
    stream.deleteMessage = stream.partialUpdateMessage as never;
    const r = await erase();
    expect(r.failed).toEqual([]);
    expect(r.left).toHaveLength(20);
  });

  it('one of our own rows is refused: only it stays; the database down is a failure', async () => {
    t().run_meetup_messages.push({ id: 'm4', athlete_id: ME, body: 'second', kind: 'user' });
    const from = db.client.from.bind(db.client);
    let code = '23514';
    (db.client as any).from = (n: string) => {
      const q = from(n) as any;
      if (n !== 'run_meetup_messages') return q;
      const update = q.update.bind(q);
      q.update = (p: object) => ({ eq: (c: string, v: string) => ({ in: async (k: string, ids: string[]) => (ids.includes('m4') ? { error: { code, message: 'no' } } : update(p).eq(c, v).in(k, ids)) }) });
      return q;
    };
    expect(await erase()).toMatchObject({ failed: [], left: ['run_meetup_messages m4'] });
    expect(t().run_meetup_messages.filter((m) => m.athlete_id === ME && m.kind === 'user').map((m) => m.body)).toEqual([ERASED_MESSAGE, 'second']);
    code = '57P01';
    expect(await erase()).toMatchObject({ failed: ['run_meetup_messages: not finished'], left: [] });
  });

  it('a made-up message with somebody else\'s photo does not delete the photo', async () => {
    const cid = msgs[1].cid, OWN = '55555555-5555-4555-8555-555555555555';
    msgs.push({ id: 'o2', cid, text: '', attachments: [chatPhotoAttachment(GROUP, PHOTO, 1, 1)], user: { id: OTHER } }, mine('g2', { cid, attachments: [chatPhotoAttachment(GROUP, OWN, 1, 1)] }));
    const before = others();
    expect(await erase()).toMatchObject({ failed: [], left: [] });
    expect(removed.every((p) => p.includes(OWN)) && removed.length).toBe(3);
    expect(others()).toBe(before);
  });

  it.each([400, 500])('it cannot be found out whose photo it is (%s): the file stays and is reported, the message goes', async (photoSearch) => {
    stream = fakeStream({ photoSearch });
    expect(await erase()).toMatchObject({ failed: [], left: [`${photo} (owner not checked)`] });
    expect(removed).toEqual([]);
    expect(msgs.find((m) => m.id === 'g1')).toMatchObject({ type: 'deleted', attachments: [] });
  });

  it('Stream fails: our own rows and the Stream profile are left for the next run too', async () => {
    stream = fakeStream({ failOn: 'r1' });
    await erase();
    expect(t().run_meetup_messages[0].body).toBe('see you at six');
    expect(stream.profiles[ME].name).toBe('Dana · רץ');
    stream = fakeStream();
    expect((await erase()).failed).toEqual([]);
    expect(t().run_meetup_messages[0].body).toBe(ERASED_MESSAGE);
    expect(stream.profiles[ME]).toEqual({ name: FORMER_MEMBER });
  });

  it('Stream still lists a message an earlier run deleted: that is done, not failed', async () => {
    await erase();
    stream = fakeStream({ stale: true });
    expect((await erase()).failed).toEqual([]);
  });

  it('reading is on the clock: what was read is erased, the rest is reported, and repeating finishes', async () => {
    msgs = Array.from({ length: 257 }, (_, i) => mine(`x${i}`, { cid: 'messaging:run-1' }));
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const slow = () => { const s = fakeStream(); const search = s.search; s.search = async (...a) => { now += 11_000; return search(...a); }; return s; };
    try {
      stream = slow();
      expect(await erase()).toMatchObject({ found: { stream: 100 }, erased: 100, failed: ['stream: not all read (out of time)'] });
      expect(t().run_meetup_messages[0].body).toBe('see you at six');
      await erase();
      expect((await erase()).failed).toEqual([]);
    } finally { clock.mockRestore(); }
    expect(msgs.every((m) => m.type === 'deleted')).toBe(true);
  });

  it('Stream down is a failure; tables not made yet are not', async () => {
    stream = fakeStream({ down: true });
    expect((await erase()).failed).toEqual(['stream: chats not listed (status 503)']);
    db = createMemoryDb({ schema: { athletes: SCHEMA.athletes } });
    expect((await eraseChatMessages(db.client as never, null, ME, { write: true })).failed).toEqual([]);
  });

  it('the Stream keys are missing: it stops, and nothing is changed', async () => {
    const before = JSON.stringify([t(), msgs]);
    const r = await eraseChatMessages(db.client as never, () => { throw new Error('STREAM_API_KEY / STREAM_API_SECRET not configured'); }, ME, { write: true });
    expect(r).toMatchObject({ erased: 0, failed: ['stream: no connection (keys missing?)'], left: [] });
    expect(JSON.stringify([t(), msgs])).toBe(before);
  });

  it.each([400, 403, 404, 500])('the whole search is refused (%s): never taken for "no messages"', async (status) => {
    stream.search = async () => { throw Object.assign(new Error('bad filter'), { status, code: 4, response: { status } }); };
    expect(await erase()).toMatchObject({ erased: 0, failed: [`stream: not read (status ${status})`], left: [] });
    expect(t().run_meetup_messages[0].body).toBe('see you at six');
  });

  it('one of our own tables cannot be read, whatever the reason: it stops too', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (n: string) => (n === 'ai_coach_messages' ? { select: () => ({ eq: () => ({ order: () => ({ range: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }) }) }) }) } : from(n));
    expect(await erase()).toMatchObject({ erased: 0, failed: ['ai_coach_messages: not read'], left: [] });
    expect(stream.calls).toEqual([]);
  });

  it('time runs out while looking whose photo it is: that message keeps its words and its photo for the next run, the others go', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const search = stream.search;
    stream.search = async (...a) => { const r = await search(...a); if (a[1]['user.id']) return r; now += 14_000; return { ...r, next: 'more' }; };
    try {
      expect(await erase()).toMatchObject({ erased: 2, failed: ['stream: 1 left (out of time): g1'], left: [] });
    } finally { clock.mockRestore(); }
    expect(msgs.find((m) => m.id === 'g1')).toMatchObject({ text: 'words g1', attachments: [{ photo_id: PHOTO }] });
    expect(removed).toEqual([]);
    stream = fakeStream();
    expect(await erase()).toMatchObject({ failed: [], left: [] });
    expect(removed).toHaveLength(3);
  });

  const FILE = '66666666-6666-4666-8666-66666666666a';
  const at = (path: string, sig = 'a') => ({ type: 'image', image_url: `https://eu-central.stream-io-cdn.com${path}?Signature=${sig}` });
  const path = `/9/images/${FILE}.Dana.jpg`;
  const theirs = (attachments: unknown[], cid = 'messaging:run-other') => msgs.push({ id: 'o3', cid, text: '', attachments, user: { id: OTHER } });

  it('a photo or a file sent from the web is deleted at Stream, once each; other addresses are left alone', async () => {
    const pdf = '/9/attachments/77777777-7777-4777-8777-777777777777.x.pdf';
    msgs[0].attachments = [
      at(path), { ...at(path), thumb_url: at(path).image_url }, { type: 'file', asset_url: `https://eu-central.stream-io-cdn.com${pdf}` },
      { type: 'image', image_url: `https://club.example/${FILE}.png` }, { type: 'image', image_url: `https://stream-io-cdn.com.evil.example/${FILE}.png` }, { type: 'image', image_url: 'nonsense' }, null,
    ];
    expect(await erase()).toMatchObject({ failed: [], left: [] });
    expect(uploadsGone).toEqual([`image messaging:run-r1 ${path}`, `file messaging:run-r1 ${pdf}`]);
  });

  it('somebody else\'s photo, its address posted by the member in another chat, is not deleted', async () => {
    msgs[0].attachments = [at(path)];
    theirs([at(path, 'b')]);
    expect(await erase()).toMatchObject({ failed: [], left: [] });
    expect(uploadsGone).toEqual([]);
  });

  it.each([
    ['one encoded character', path.replace('666a', '666%61')], ['encoded twice', path.replace('666a', '666%2561')],
    ['capital letters', path.replace('666a', '666A')], ['another name after the id', `/9/images/${FILE}.other.jpg`],
    ['behind another id', `/9/images/88888888-8888-4888-8888-888888888888/../${FILE}.Dana.jpg`],
  ])('nor when the address is written differently: %s', async (_what, written) => {
    msgs[0].attachments = [at(written)];
    theirs([at(path)], msgs[0].cid);
    await erase();
    expect(uploadsGone).toEqual([]);
    // And the other way round.
    msgs[0] = mine('r1', { attachments: [at(path)] });
    msgs[msgs.length - 1].attachments = [at(written)];
    await erase();
    expect(uploadsGone).toEqual([]);
  });

  it('no id in the address: it cannot be compared, so the file stays and is named, with its path in the log', async () => {
    msgs[0].attachments = [at('/9/images/holiday.jpg')];
    expect(await erase()).toMatchObject({ failed: [], left: ['file without an id of message r1 (owner not checked)'] });
    expect(uploadsGone).toEqual([]);
    expect(errors.mock.calls.join()).toContain('/9/images/holiday.jpg');
    expect(msgs[0]).toMatchObject({ type: 'deleted' });
  });

  it('one file with an id and one without: only the first is deleted', async () => {
    msgs[0].attachments = [at(path), at('/9/images/holiday.jpg')];
    theirs([at('/9/images/holiday.jpg')]);
    expect(await erase()).toMatchObject({ failed: [], left: ['file without an id of message r1 (owner not checked)'] });
    expect(uploadsGone).toEqual([`image messaging:run-r1 ${path}`]);
  });

  it('the search over all chats runs out of time: the file stays and is named, the message goes', async () => {
    msgs = [mine('r1', { attachments: [at(path)] })];
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const search = stream.search;
    stream.search = async (...a) => { const r = await search(...a); if (a[1]['user.id']) return r; now += 16_000; return { ...r, next: 'more' }; };
    try { expect(await erase()).toMatchObject({ failed: [], left: [`file ${FILE} of message r1 (owner not checked)`] }); } finally { clock.mockRestore(); }
    expect(uploadsGone).toEqual([]);
  });

  it.each([[403, 'refused'], [404, 'not found']])('Stream answers %s to deleting the file: it is named by its ids, without the file\'s own name', async (status, because) => {
    msgs[0].attachments = [at(path)];
    uploadRefused = status;
    expect(await erase()).toMatchObject({ failed: [], left: [`file ${FILE} of message r1 (${because})`] });
  });

  it('the file is deleted, then the edit has to be tried again: the file is not called "not found"', async () => {
    msgs[0].attachments = [at(path)];
    const edit = stream.partialUpdateMessage; let first = true;
    stream.partialUpdateMessage = async (...a) => { if (first && a[0] === 'r1') { first = false; uploadRefused = 404; throw Object.assign(new Error('late'), { status: 500 }); } return edit(...a); };
    expect(await erase()).toMatchObject({ failed: [], left: [] });
    expect(uploadsGone).toHaveLength(1);
  });

  it('a photo file is refused, and then the run stops: the file is still named', async () => {
    (db.client as any).storage = { from: () => ({ remove: async () => ({ error: { status: 403, message: 'no' } }) }) };
    stream = fakeStream({ failOn: 'r1' });
    expect(await erase()).toMatchObject({ failed: ['stream: 1 left (status 429): r1'], left: [photo] });
    expect(msgs.find((m) => m.id === 'g1')).toMatchObject({ attachments: [] });
  });

  it('a photo file is refused, and then the delete of its own message too: both are named', async () => {
    (db.client as any).storage = { from: () => ({ remove: async () => ({ error: { status: 403, message: 'no' } }) }) };
    stream = fakeStream({ keepId: 'g1', status: 403 });
    expect((await erase()).left.sort()).toEqual(['message g1', photo]);
  });

  it.each([500, 503, null])('the edit gets no clear answer (%s), twice: the message is deleted all the same', async (status) => {
    stream = fakeStream({ failOn: 'r1', status });
    expect(await erase()).toMatchObject({ failed: [], left: ['message r1 (deleted, words still at Stream)'] });
    expect(stream.calls.filter((c) => / r1( |$)/.test(c))).toEqual([`update r1 by ${ME}`, `update r1 by ${ME}`, 'delete r1']);
  });

  it.each([400, 403])('the edit is refused (%s): the message is deleted all the same, and named, because Stream still has the words', async (status) => {
    stream = fakeStream({ failOn: 'r1', status });
    expect(await erase()).toMatchObject({ erased: 8, failed: [], left: ['message r1 (deleted, words still at Stream)'] });
    expect(msgs.find((m) => m.id === 'r1')).toMatchObject({ type: 'deleted' });
  });

  it('the fields our apps add to a message go too, and Stream\'s own are left alone', async () => {
    Object.assign(msgs[0], { workout_date: '2026-12-01', academy_feedback: { note: 'my knee' }, reply_count: 2, pinned: false });
    expect(await erase()).toMatchObject({ failed: [], left: [] });
    expect(msgs[0]).not.toHaveProperty('workout_date');
    expect(msgs[0]).not.toHaveProperty('academy_feedback');
    expect(msgs[0]).toMatchObject({ text: ERASED_MESSAGE, reply_count: 2, pinned: false });
  });

  it('Stream does not accept that: the words go all the same, and the message is named', async () => {
    Object.assign(msgs[0], { workout_date: '2026-12-01' });
    stream = fakeStream({ noUnset: true });
    expect(await erase()).toMatchObject({ failed: [], left: ['message r1 (added fields kept)'] });
    expect(msgs[0]).toMatchObject({ text: ERASED_MESSAGE, type: 'deleted' });
  });

  it('what Stream or the database wrote is nowhere, not in the lists and not in the log; the status is', async () => {
    const secret = 'raw text from the service';
    const boom = (status: number) => async () => { throw Object.assign(new Error(secret), { status }); };
    for (const status of [403, 500, 429]) {
      stream = fakeStream(); stream.partialUpdateMessage = boom(status) as never; stream.deleteMessage = boom(status) as never;
      expect(JSON.stringify(await erase())).not.toContain(secret);
      stream = fakeStream(); stream.search = boom(status) as never;
      expect(JSON.stringify(await erase())).not.toContain(secret);
    }
    expect(errors.mock.calls.join()).not.toContain(secret);
    expect(errors.mock.calls.join()).toContain('status 403');
  });

  describe('a club with more than 500 chats', () => {
    const at2 = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
    beforeEach(() => { const list = Array.from({ length: 620 }, (_, i) => ({ cid: `messaging:run-old-${i}`, created_at: at2(i) })); channels = () => list; });

    it('a message in the last of them is found and erased', async () => {
      msgs.push(mine('far', { cid: 'messaging:run-far' }));
      expect(await erase()).toMatchObject({ found: { stream: 4 }, failed: [], left: [] });
      expect(msgs.at(-1)).toMatchObject({ text: ERASED_MESSAGE, type: 'deleted' });
    });
    it('a photo somebody else shows in the last of them is not deleted', async () => {
      msgs[0].attachments = [at(path)];
      theirs([at(path)], 'messaging:run-far');
      expect(await erase()).toMatchObject({ failed: [], left: [] });
      expect(uploadsGone).toEqual([]);
    });
    it('no search asks about more than 500, and together they ask about all of them', async () => {
      const asked: string[][] = []; const search = stream.search;
      stream.search = async (...a) => { asked.push((a[0].cid as { $in: string[] }).$in); return search(...a); };
      msgs = [mine('r1')];
      await erase();
      expect(Math.max(...asked.map((x) => x.length))).toBeLessThanOrEqual(500);
      expect(new Set(asked.flat()).size).toBe(621);
    });
    it('many made at the same moment, and one deleted while they are listed: none is missed', async () => {
      const list = Array.from({ length: 200 }, (_, i) => ({ cid: `messaging:run-old-${i}`, created_at: at2(i < 100 ? 5 : i) }));
      channels = () => list;
      const query = stream.queryChannelsRequest; let n = 0;
      stream.queryChannelsRequest = async (...a) => { if (++n === 6) list.splice(0, 1); return query(...a); };
      const all = await listChannels(stream as never, Infinity);
      expect(new Set(all)).toEqual(new Set([...Array.from({ length: 200 }, (_, i) => `messaging:run-old-${i}`), ...msgs.map((m) => m.cid)]));
    });
    it.each(['refused', 'out of time', 'same moment'])('the list is not read to its end (%s): it stops, nothing is erased and no file is deleted', async (what) => {
      msgs[0].attachments = [at(path)];
      const before = JSON.stringify([{ ...t(), app_settings: [] }, msgs]);
      const query = stream.queryChannelsRequest; let n = 0; let now = 0;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      if (what === 'same moment') channels = () => Array.from({ length: 1100 }, (_, i) => ({ cid: `messaging:run-old-${i}`, created_at: at2(5) }));
      else stream.queryChannelsRequest = async (...a) => { if (++n > 3) { if (what === 'refused') throw Object.assign(new Error('x'), { status: 429 }); now += 7_000; } return query(...a); };
      try {
        expect(await erase()).toMatchObject({ erased: 0, left: [], failed: [`stream: chats not listed (${{ refused: 'status 429', 'out of time': 'out of time', 'same moment': 'no answer' }[what]})`] });
      } finally { clock.mockRestore(); }
      expect(JSON.stringify([{ ...t(), app_settings: [] }, msgs])).toBe(before);
      expect(uploadsGone).toEqual([]);
    });
  });

  describe('more chats than one try can list', () => {
    const at3 = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
    const kept = () => t().app_settings.find((r) => r.key === channelsKey(ME));
    let now = 0; let pages = 0;
    let clock: { mockRestore: () => void };
    beforeEach(() => {
      now = 0; pages = 0;
      const list = Array.from({ length: 2400 }, (_, i) => ({ cid: `messaging:run-old-${i}`, created_at: at3(i) })); channels = () => list;
      msgs.push(mine('far', { cid: 'messaging:run-far' }));
      clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    });
    afterEach(() => { clock.mockRestore(); });
    /** 150 ms a page: about 1,300 chats in the third of the time that listing has. */
    const slow = () => { const s = fakeStream(); const query = s.queryChannelsRequest; s.queryChannelsRequest = async (...a) => { now += 150; pages++; return query(...a); }; return s; };

    it('the first try keeps the list, the next one goes on after it and erases, in the very last chat too', async () => {
      stream = slow();
      const before = others();
      expect(await erase()).toMatchObject({ erased: 0, left: [], failed: ['stream: chats not listed (out of time)'] });
      expect(stream.calls).toEqual([]);
      expect(msgs.at(-1)).toMatchObject({ text: 'words far' });
      expect(JSON.parse(String(kept()!.value)).cids).toHaveLength(2404 + 1);
      expect(String(kept()!.value)).not.toMatch(/words|Dana/);
      pages = 0;
      expect(await erase()).toMatchObject({ found: { stream: 4 }, failed: [], left: [] });
      expect(pages).toBeLessThan(10);
      expect(msgs.at(-1)).toMatchObject({ text: ERASED_MESSAGE, type: 'deleted' });
      expect(others()).toBe(before);
    });
    it('every try gets further, also when Stream stops in the middle', async () => {
      const sizes: number[] = [];
      for (let run = 0; run < 3; run++) {
        stream = slow();
        const query = stream.queryChannelsRequest; let n = 0;
        stream.queryChannelsRequest = async (...a) => { if (++n > 20) throw Object.assign(new Error('x'), { status: 429 }); return query(...a); };
        expect((await erase()).failed).toEqual(['stream: chats not listed (status 429)']);
        sizes.push(JSON.parse(String(kept()!.value)).cids.length);
      }
      expect(sizes[0]).toBeGreaterThan(500);
      expect(sizes[1]).toBeGreaterThan(sizes[0]); expect(sizes[2]).toBeGreaterThan(sizes[1]);
    });
    it('a chat made between the tries is in it, and a kept list that cannot be read starts over', async () => {
      stream = slow();
      await erase();
      msgs.push(mine('new', { cid: 'messaging:run-new' }));
      const list = [...channels(), { cid: 'messaging:run-new', created_at: '2026-12-01T00:00:00Z' }]; channels = () => list;
      expect((await erase()).failed).toEqual([]);
      expect(msgs.at(-1)).toMatchObject({ type: 'deleted' });
      kept()!.value = '{"from":7,"cids":"x"}';
      channels = () => [];
      expect((await erase()).failed).toEqual([]);
    });
    it('a count keeps nothing; one person\'s list is not another\'s', async () => {
      stream = slow();
      await erase({ write: false });
      expect(t().app_settings).toEqual([]);
      await eraseChatMessages(db.client as never, () => stream as never, OTHER, { write: true });
      expect(t().app_settings.map((r) => r.key)).toEqual([channelsKey(OTHER)]);
      expect(kept()).toBeUndefined();
    });
  });

  describe('once more, after the login is gone', () => {
    const again = (left: string[] = []) => closeChats(db.client as never, () => stream as never, ME, left);
    it('the name written back and a chat they were put in again: both go, only theirs, and their tokens stop', async () => {
      await erase();
      Object.assign(stream.profiles[ME], { name: 'Dana · רץ', image: 'x' });
      members['messaging:run-1'].push(ME);
      const before = others();
      stream.calls.length = 0;
      expect(await again()).toEqual([]);
      expect(stream.profiles[ME]).toEqual({ name: FORMER_MEMBER });
      expect(members['messaging:run-1']).toEqual([OTHER]);
      expect(stream.calls).toEqual([`tokens of ${ME}`, `out of messaging:run-1: ${ME}`]);
      expect(others()).toBe(before);
    });
    it('what the first look had left of these is asked again; the rest of the list stays', async () => {
      expect(await again(['message r1', 'stream profile', 'member of messaging:quiet'])).toEqual(['message r1']);
    });
    it('Stream is down: it never throws, and says what is left', async () => {
      stream = fakeStream({ down: true });
      expect(await again()).toEqual(['stream tokens', 'stream: still in some chats', 'stream profile']);
      expect(await closeChats(db.client as never, () => { throw new Error('no keys'); }, ME, ['message r1'])).toEqual(['message r1', 'stream: not looked at again']);
    });
    it('no Stream user: nothing is left', async () => {
      stream = fakeStream({ noUser: true }); members = {};
      expect(await again()).toEqual([]);
    });
    it('a token says when it was made, a little early', () => { expect(tokenIssuedAt(1_000_000_000)).toBe(999_940); });
  });

  describe('a search that may not have brought everything', () => {
    const others = (change: (r: { results: Array<{ message: Msg }>; next?: string }) => object) => {
      const search = stream.search;
      stream.search = async (...a) => { const r = await search(...a); return a[1]['user.id'] ? r : { ...r, ...change(r as never) } as never; };
    };
    const full = Array.from({ length: 100 }, (_, i) => ({ message: { id: `z${i}`, attachments: [], user: { id: OTHER } } }));
    const both = () => { msgs[0].attachments = [at(path)]; };
    const kept = { failed: [], left: [`${photo} (owner not checked)`, `file ${FILE} of message r1 (owner not checked)`] };
    const sorted = async () => { const r = await erase(); return { failed: r.failed, left: r.left.sort().reverse() }; };

    it('the message itself is not in it: its photo and its file stay, and are named', async () => {
      both(); others((r) => ({ results: r.results.filter((x) => x.message.user.id !== ME) }));
      expect(await sorted()).toEqual(kept);
      expect([removed, uploadsGone]).toEqual([[], []]);
    });
    it('a full page without a next one: the same', async () => {
      both(); others((r) => ({ results: [...r.results, ...full].slice(0, 100) }));
      expect(await sorted()).toEqual(kept);
      expect([removed, uploadsGone]).toEqual([[], []]);
    });
    it('the member\'s own messages, a full page without a next one: what came is erased, and it is not called finished', async () => {
      msgs = Array.from({ length: 130 }, (_, i) => mine(`x${i}`, { cid: 'messaging:run-1' }));
      const search = stream.search;
      stream.search = async (...a) => ({ ...(await search(...a)), next: undefined });
      expect(await erase()).toMatchObject({ erased: 100, failed: ['stream: not all read (there may be more)'] });
      expect(await erase()).toMatchObject({ failed: [] });
    });
  });

  describe('taken out of the chats', () => {
    const quiet = { cid: 'messaging:quiet', created_at: '2026-05-01T00:00:00Z' };
    beforeEach(() => { channels = () => [quiet]; });

    it('out of every one, also where they never wrote; everybody else stays, with their messages', async () => {
      const before = others();
      expect(await erase()).toMatchObject({ leftChats: 2, failed: [], left: [] });
      expect(members).toEqual({ 'messaging:run-r1': [OTHER], 'messaging:run-1': [OTHER], 'messaging:quiet': [OTHER] });
      expect(stream.calls.filter((c) => c.startsWith('out of')).every((c) => c.endsWith(`: ${ME}`))).toBe(true);
      expect(others()).toBe(before);
      expect(await erase()).toMatchObject({ leftChats: 0, failed: [], left: [] });
    });
    it('one refuses for good: the others go, and it is named', async () => {
      stream = fakeStream({ stuckIn: 'messaging:quiet' });
      expect(await erase()).toMatchObject({ leftChats: 1, failed: [], left: ['member of messaging:quiet'] });
      expect(members['messaging:run-r1']).toEqual([OTHER]);
      expect(t().run_meetup_messages[0].body).toBe(ERASED_MESSAGE);
    });
    it.each([429, 500])('Stream is in trouble (%s): it stops, and a repeat finishes', async (status) => {
      stream = fakeStream({ stuckIn: 'messaging:quiet', status });
      expect(await erase()).toMatchObject({ failed: [`stream: still in some chats (status ${status})`], left: [] });
      expect(t().run_meetup_messages[0].body).toBe('see you at six');
      stream = fakeStream();
      expect(await erase()).toMatchObject({ failed: [], left: [] });
      expect(Object.values(members).flat()).not.toContain(ME);
    });
    it('a count changes nobody\'s chats', async () => {
      const before = JSON.stringify(members);
      await erase({ write: false });
      expect(JSON.stringify(members)).toBe(before);
    });
  });

  it.each(['', 'a1', '..'])('no real id (%j): nothing is read, nothing is asked', async (id) => {
    const asked = vi.fn();
    expect((await eraseChatMessages(db.client as never, asked as never, id, { write: true })).failed).toEqual(['no athlete']);
    expect(asked).not.toHaveBeenCalled();
    expect(db.log).toHaveLength(0);
  });
});
