import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * A message to several packs or people that failed part-way (lib/publish/earlier-try): the same message sent again by the
 * same sender within ten minutes goes to the ones left out only. Through the real route; no real push.
 */
const SCHEMA = {
  feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'group_id', 'visibility', 'occurred_at', 'pinned_until', 'deleted_at'],
  scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id', 'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'status', 'created_by', 'last_sent_at', 'sent_count'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  app_settings: ['key', 'value', 'updated_at'],
  athletes: ['id', 'name', 'email'],
};
type Q = { table: string; op: string; payload: unknown };
let refuse: (q: Q) => boolean = () => false;
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
const user = { email: 'a@x.test', athleteId: 'me', name: 'Coach' };
vi.mock('@/lib/access/publish-gate', () => ({ publishGate: async () => ({ denied: null, user }) }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
/** Who was sent to, in order, and what the send does for them. */
const sent: string[] = [];
let sendTo: (id: string) => Promise<{ sent: number }> = async () => ({ sent: 1 });
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (_k: string, to: { id: string }) => { sent.push(to.id); return sendTo(to.id); } }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {} }));

const { POST } = await import('@/app/api/admin/publish/message/route');
const { ALREADY_SENT, EARLIER_TRY_UNSURE } = await import('@/lib/publish/earlier-try');
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [A, B, C] = [id(1), id(2), id(3)];
const people = (...ids: string[]) => ({ mode: 'people', athleteIds: ids });
const packs = (...ids: string[]) => ({ mode: 'groups', groupIds: ids });
const send = async (audience: object, over: Record<string, unknown> = {}) => {
  sent.length = 0;
  const r = await POST(new Request('https://x.test/api/admin/publish/message', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'שורה\nגוף', push: true, audience, ...over }),
  }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown>, to: [...sent] };
};
const isRow = (q: Q, op: string) => q.table === 'scheduled_notifications' && q.op === op;
/** The row of this person or pack cannot be written: the try stops there. */
const stopAt = (who: string) => { refuse = (q) => isRow(q, 'insert') && (q.payload as { audience_id: string }).audience_id === who; };
const clear = () => { refuse = () => false; };
const rowsOf = (who: string) => mem.tables.scheduled_notifications.filter((r) => r.audience_id === who);
const kept = () => mem.tables.app_settings.filter((r) => String(r.key).startsWith('publish_tries:') && r.value !== '{}');
const later = (min: number) => vi.setSystemTime(Date.now() + min * 60_000);
const UNSURE = { status: 409, body: EARLIER_TRY_UNSURE, to: [] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
  mem = createMemoryDb({ schema: SCHEMA, fail: (q) => (refuse(q) ? { message: 'refused' } : null) });
  clear();
  sendTo = async () => ({ sent: 1 });
  user.athleteId = 'me';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return () => { vi.useRealTimers(); };
});

describe('the try that stopped part-way', () => {
  it('answers 500 with how many got it and how many did not', async () => {
    stopAt(C);
    const r = await send(people(A, B, C));
    expect(r).toMatchObject({ status: 500, to: [A, B], body: { error: 'Failed to publish', code: 'partly_sent', reached: 2, notReached: 1 } });
    expect(r.body.message).toContain('ל־2 מתוך 3 אנשים');
    expect(r.body.message).toContain('לא יקבל שוב.');
  });
  it('nobody got it: the plain 500, nothing kept, and the next send goes to everybody', async () => {
    stopAt(A);
    expect(await send(people(A, B))).toMatchObject({ status: 500, to: [], body: { error: 'Failed to publish' } });
    expect(kept()).toEqual([]);
    clear();
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [A, B] });
  });
  it('who got it cannot be kept before the first send: nothing is sent', async () => {
    refuse = (q) => q.table === 'app_settings' && q.op === 'upsert';
    expect(await send(people(A, B))).toMatchObject({ status: 500, to: [], body: { error: 'Failed to publish' } });
    expect(mem.tables.scheduled_notifications).toEqual([]);
  });
});

describe('the second try', () => {
  it('people: only the ones left out, and the answer says so', async () => {
    stopAt(B);
    await send(people(A, B, C));
    clear();
    const r = await send(people(A, B, C));
    expect(r).toMatchObject({ status: 200, to: [B, C], body: { skipped: 1, notifications: 2 } });
    expect(r.body.notice).toContain('לא נשלח להם שוב: 1');
    expect([A, B, C].map((p) => rowsOf(p).map((x) => x.status))).toEqual([['sent'], ['sent'], ['sent']]);
    expect(kept()).toEqual([]);
  });
  it('stops again further on: the third goes only to the last one', async () => {
    stopAt(B);
    await send(people(A, B, C));
    stopAt(C);
    expect(await send(people(A, B, C))).toMatchObject({ status: 500, to: [B], body: { reached: 2, notReached: 1 } });
    clear();
    expect(await send(people(A, B, C))).toMatchObject({ status: 200, to: [C], body: { skipped: 2 } });
  });
  it('packs: one post each, one message id, and the pin is on all of them', async () => {
    mem.tables.feature_enablements.push({ feature: 'pack_feed_audience', scope_type: 'club', scope_id: '*', enabled: true, set_by: null, set_at: null });
    stopAt(B);
    await send(packs(A, B), { pin: 'day' });
    clear();
    const r = await send(packs(A, B), { pin: 'day' });
    expect(r).toMatchObject({ status: 200, to: [B], body: { skipped: 1 } });
    expect(r.body).not.toHaveProperty('pinned');
    const posts = mem.tables.feed_items as Array<{ group_id: string; pinned_until: string | null; payload: { messageId: string } }>;
    expect(posts.map((p) => [p.group_id, !!p.pinned_until])).toEqual([[A, true], [B, true]]);
    expect(new Set(posts.map((p) => p.payload.messageId)).size).toBe(1);
  });
  it('everybody asked for has it already: nothing is sent', async () => {
    stopAt(B);
    await send(people(A, B));
    clear();
    expect(await send(people(A))).toMatchObject({ status: 200, to: [], body: { skipped: 1, notifications: 0 } });
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [B] });
  });
  it('sent to, and no device took it: that is no proof, so it is sent again on the same row', async () => {
    sendTo = async (who) => ({ sent: who === A ? 0 : 1 });
    stopAt(C);
    expect((await send(people(A, B, C))).body).toMatchObject({ reached: 1, notReached: 2 });
    clear();
    sendTo = async () => ({ sent: 1 });
    expect(await send(people(A, B, C))).toMatchObject({ status: 200, to: [A, C], body: { skipped: 1 } });
    expect(rowsOf(A)).toMatchObject([{ status: 'sent', sent_count: 1 }]);
  });
  it('left for the scanner in the failed try: not counted as reached, and sent to in the second', async () => {
    const { PeopleNotRead } = await import('@/lib/notifications/people-not-read');
    sendTo = async (who) => { if (who === B) throw new PeopleNotRead('the club'); return { sent: 1 }; };
    stopAt(C);
    expect((await send(people(A, B, C))).body).toMatchObject({ reached: 1, notReached: 2 });
    clear();
    sendTo = async () => ({ sent: 1 });
    expect(await send(people(A, B, C))).toMatchObject({ status: 200, to: [B, C] });
  });
});

describe('not a second try: everybody, as before', () => {
  const failFirst = async () => { stopAt(B); await send(people(A, B)); clear(); };
  it('after a full success', async () => {
    await send(people(A, B));
    expect(kept()).toEqual([]);
    const r = await send(people(A, B));
    expect(r).toMatchObject({ status: 200, to: [A, B] });
    expect(r.body).not.toHaveProperty('skipped');
  });
  it('after a full success whose record could not be taken away', async () => {
    let n = 0;
    refuse = (q) => q.table === 'app_settings' && q.op === 'upsert' && ++n > 1;
    expect((await send(people(A, B))).status).toBe(200);
    clear();
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [A, B] });
  });
  it('after a second try that succeeded', async () => {
    await failFirst();
    await send(people(A, B));
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [A, B] });
  });
  it('ten minutes on', async () => {
    await failFirst();
    later(10);
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [A, B] });
  });
  it('nine minutes on it still is one', async () => {
    await failFirst();
    later(9);
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [B] });
  });
  it('the ten minutes count from the end of a slow first try', async () => {
    stopAt(B);
    sendTo = async () => { later(4); return { sent: 1 }; };
    expect((await send(people(A, B))).status).toBe(500);
    clear();
    later(9);
    sendTo = async () => ({ sent: 1 });
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [B] });
  });
  it('other words, another sender, another kind of audience', async () => {
    await failFirst();
    expect((await send(people(A, B), { text: 'אחר' })).to).toEqual([A, B]);
    expect((await send(packs(A, B))).to).toEqual([A, B]);
    user.athleteId = 'other';
    expect((await send(people(A, B))).to).toEqual([A, B]);
    user.athleteId = 'me';
    expect((await send(people(A, B))).to).toEqual([B]);
  });
  it('one person alone: nothing is kept', async () => {
    await send(people(A));
    expect(mem.tables.app_settings).toEqual([]);
  });
});

describe('not known who got it: an error that says so, and nothing is sent', () => {
  it.each([['the record', 'app_settings'], ['the rows', 'scheduled_notifications']])('%s cannot be read', async (_n, table) => {
    stopAt(B);
    await send(people(A, B));
    refuse = (q) => q.table === table && q.op === 'select';
    expect(await send(people(A, B))).toEqual(UNSURE);
    clear();
    expect(await send(people(A, B))).toMatchObject({ status: 200, to: [B] });
  });
  it('one was sent to and could not be marked', async () => {
    refuse = (q) => (isRow(q, 'update') && (q.payload as { status?: string }).status === 'sent') || (isRow(q, 'insert') && (q.payload as { audience_id: string }).audience_id === B);
    const first = await send(people(A, B));
    expect(first.body).toMatchObject({ reached: 1, notReached: 1 });
    expect(first.body.message).not.toContain('אפשר לשלוח');
    clear();
    expect(await send(people(A, B))).toEqual(UNSURE);
  });
  it.each([['second', B], ['first', A]])('the send to the %s one broke off in the middle', async (_n, who) => {
    sendTo = async (x) => { if (x === who) throw new Error('push down'); return { sent: 1 }; };
    const first = await send(people(A, B));
    expect(first.status).toBe(500);
    expect(String(first.body.message ?? '')).not.toContain('אפשר לשלוח');
    sendTo = async () => ({ sent: 1 });
    expect(await send(people(A, B))).toEqual(UNSURE);
  });
  it('it broke off, and that could not be kept either: still not sent again, and no cron finds its row', async () => {
    let n = 0;
    refuse = (q) => q.table === 'app_settings' && q.op === 'upsert' && ++n > 1;
    sendTo = async (x) => { if (x === B) throw new Error('push down'); return { sent: 1 }; };
    expect((await send(people(A, B))).status).toBe(500);
    expect(rowsOf(B)).toMatchObject([{ status: 'scheduled', next_run_at: null }]);
    clear();
    sendTo = async () => ({ sent: 1 });
    expect(await send(people(A, B))).toEqual(UNSURE);
    later(6);
    expect(await send(people(A, B))).toEqual(UNSURE);
  });
  it('it broke off, and that was kept: its row is gone', async () => {
    sendTo = async (x) => { if (x === B) throw new Error('push down'); return { sent: 1 }; };
    await send(people(A, B));
    expect(rowsOf(B)).toEqual([]);
  });
  it('the scanner took a waiting row and has not written how many got it', async () => {
    const { PeopleNotRead } = await import('@/lib/notifications/people-not-read');
    sendTo = async (who) => { if (who === B) throw new PeopleNotRead('the club'); return { sent: 1 }; };
    refuse = (q) => {
      if (!isRow(q, 'insert') || (q.payload as { audience_id: string }).audience_id !== C) return false;
      Object.assign(rowsOf(B)[0], { status: 'sent', sent_count: 0 });
      return true;
    };
    await send(people(A, B, C));
    clear();
    expect(await send(people(A, B, C))).toEqual(UNSURE);
    rowsOf(B)[0].sent_count = 1;
    expect(await send(people(A, B, C))).toMatchObject({ status: 200, to: [C], body: { skipped: 2 } });
  });
  it('a second tap while the first is still sending', async () => {
    let second: Awaited<ReturnType<typeof send>> | null = null;
    sendTo = async (who) => { if (who === B && !second) { sendTo = async () => ({ sent: 1 }); second = await send(people(A, B)); } return { sent: 1 }; };
    expect((await send(people(A, B))).status).toBe(200);
    expect(second).toEqual(UNSURE);
  });
});

describe('to the whole club', () => {
  const ALL = { mode: 'all' };
  const club = (over: Record<string, unknown> = {}) => send(ALL, over);
  const clubRows = () => mem.tables.scheduled_notifications.filter((r) => r.audience_type === 'all');
  it('the same message again, after an answer that got lost: not sent, and the answer is the first one with a notice', async () => {
    sendTo = async () => ({ sent: 62 });
    expect(await club()).toMatchObject({ status: 200, body: { sent: 62, notifications: 1 } });
    later(9);
    const r = await club();
    expect(r).toMatchObject({ status: 200, to: [], body: { sent: 62, notifications: 0, scheduled: false, skipped: 1 } });
    expect(r.body.notice).toContain(ALREADY_SENT);
    expect(clubRows()).toHaveLength(1);
    expect(mem.tables.feed_items).toHaveLength(1);
  });
  it('a third tap does not start the ten minutes again', async () => {
    await club(); later(6); await club(); later(4);
    expect((await club()).to).toHaveLength(1);
  });
  it('a second tap while the first is still sending', async () => {
    let second: Awaited<ReturnType<typeof send>> | null = null;
    sendTo = async () => { if (!second) { sendTo = async () => ({ sent: 1 }); second = await club(); } return { sent: 1 }; };
    expect((await club()).status).toBe(200);
    expect(second).toEqual(UNSURE);
    expect(clubRows()).toHaveLength(1);
  });
  it('it went, and the end was not kept: still known', async () => {
    let n = 0;
    refuse = (q) => q.table === 'app_settings' && q.op === 'upsert' && ++n > 1;
    expect((await club()).status).toBe(200);
    clear();
    expect(await club()).toMatchObject({ status: 200, to: [], body: { skipped: 1 } });
  });
  it.each([['other words', { text: 'אחר' }], ['another picture', { imageUrl: 'https://x.test/a.jpg' }]])('%s: sent at once', async (_n, over) => {
    await club();
    expect((await club(over)).to).toHaveLength(1);
  });
  it('another sender, the same words to a pack, and the same words ten minutes later: sent', async () => {
    await club();
    expect((await send(packs(A))).to).toEqual([A]);
    user.athleteId = 'other';
    expect((await club()).to).toHaveLength(1);
    user.athleteId = 'me';
    later(10);
    expect(await club()).toMatchObject({ status: 200, body: { notifications: 1 } });
    expect(clubRows()).toHaveLength(3);
  });
  it('failed before anybody was sent to: the next try goes out', async () => {
    refuse = (q) => isRow(q, 'insert');
    expect((await club()).status).toBe(500);
    clear();
    expect((await club()).to).toHaveLength(1);
  });
  it('broke off in the middle: not known who has it, so nothing is sent', async () => {
    sendTo = async () => { throw new Error('push down'); };
    expect((await club()).status).toBe(500);
    sendTo = async () => ({ sent: 1 });
    expect(await club()).toEqual(UNSURE);
    later(10);
    expect((await club()).to).toHaveLength(1);
  });
  it('waiting for the scanner: a second one is not sent beside it', async () => {
    const { PeopleNotRead } = await import('@/lib/notifications/people-not-read');
    sendTo = async () => { throw new PeopleNotRead('the club'); };
    expect((await club()).body).toMatchObject({ waiting: true, scheduled: true });
    sendTo = async () => ({ sent: 1 });
    expect(await club()).toEqual(UNSURE);
    expect(clubRows()).toHaveLength(1);
  });
  it('no phone took it: sent again on the same row', async () => {
    sendTo = async () => ({ sent: 0 });
    await club();
    sendTo = async () => ({ sent: 5 });
    expect(await club()).toMatchObject({ status: 200, body: { sent: 5 } });
    expect(clubRows()).toMatchObject([{ status: 'sent', sent_count: 5 }]);
  });
});
