/**
 * Web group chat receipts (chat_receipts_web): the per-message ✓ / grey ✓✓ / blue ✓✓ from a Stream
 * read map, the "who read" sheet's lists and the read-avatar placement. Pure, no React.
 */
import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FEATURES } from '@/lib/features/flags';
import {
  READ_AVATARS_MAX, deliveryReported, progressOf, readAvatars, receiptOf, receiptStates, snapshotReceipts, whoRead,
  type MemberMapLike, type ReadMapLike, type ReceiptContext, type ReceiptLine,
} from '@/lib/group-chat/receipts';

const T = (hhmm: string) => `2026-12-15T${hhmm}:00.000Z`;
const member = (id: string, name = id.toUpperCase(), joined = T('08:00')) => ({ user_id: id, user: { id, name: `${name} · רץ`, image: null }, created_at: joined });
const members = (...ids: string[]): MemberMapLike => Object.fromEntries(['me', ...ids].map((id) => [id, member(id)]));
const line = (id: string, at: string, mine = true, authorId = mine ? 'me' : 'x'): ReceiptLine => ({ id, at, mine, authorId });
const ctx = (read: ReadMapLike, m: MemberMapLike = members('a', 'b')): ReceiptContext => ({ viewerId: 'me', members: m, read });

describe('receipt per message', () => {
  const m1 = line('m1', T('10:00'));

  it('✓ sent while nobody has it', () => {
    expect(receiptOf(m1, ctx({}))).toBe('sent');
    expect(receiptOf(m1, ctx({ a: { last_read: T('09:00') }, b: { last_read: T('09:59') } }))).toBe('sent');
  });

  it('grey ✓✓ only once EVERY other member has it (WhatsApp group rule)', () => {
    expect(receiptOf(m1, ctx({ a: { last_delivered_at: T('10:01') } }))).toBe('sent');
    expect(receiptOf(m1, ctx({ a: { last_delivered_at: T('10:01') }, b: { last_delivered_message_id: 'm1' } }))).toBe('delivered');
  });

  it('a read counts as a delivery', () => {
    expect(receiptOf(m1, ctx({ a: { last_read: T('10:05') }, b: { last_delivered_at: T('10:01') } }))).toBe('delivered');
  });

  it('blue ✓✓ only once every other member has read it', () => {
    expect(receiptOf(m1, ctx({ a: { last_read: T('10:05') }, b: { last_read: T('09:00') } }))).toBe('sent');
    expect(receiptOf(m1, ctx({ a: { last_read: new Date(T('10:05')) }, b: { last_read_message_id: 'm1' } }))).toBe('read');
  });

  it('only on my own messages; never counts me or the AI coach', () => {
    expect(receiptOf(line('t', T('10:00'), false), ctx({}))).toBeNull();
    const m = { ...members('a'), aicoach: member('aicoach') };
    expect(receiptOf(m1, ctx({ a: { last_read: T('11:00') }, me: { last_read: T('09:00') } }, m))).toBe('read');
  });

  it('members who joined after the message are not waited for', () => {
    const m = { ...members('a'), late: member('late', 'Late', T('12:00')) };
    expect(receiptOf(m1, ctx({ a: { last_read: T('10:30') } }, m))).toBe('read');
    expect(receiptOf(line('m2', T('12:30')), ctx({ a: { last_read: T('13:00') } }, m))).toBe('sent');
  });

  it('alone in the room: just sent', () => {
    expect(receiptOf(m1, ctx({}, members()))).toBe('sent');
  });

  it('1:1 (owner rule 15.12): blue once the other person read it, grey once delivered', () => {
    const one = members('a');
    expect(receiptOf(m1, ctx({}, one))).toBe('sent');
    expect(receiptOf(m1, ctx({ a: { last_delivered_at: T('10:01') } }, one))).toBe('delivered');
    expect(receiptOf(m1, ctx({ a: { last_read_message_id: 'm1' } }, one))).toBe('read');
  });

  it('group (owner rule 15.12): one reader of three is not blue', () => {
    const three = members('a', 'b', 'c');
    expect(receiptOf(m1, ctx({ a: { last_read: T('10:05') } }, three))).toBe('sent');
    expect(receiptOf(m1, ctx({ a: { last_read: T('10:05') }, b: { last_read: T('10:06') } }, three))).toBe('sent');
    expect(receiptOf(m1, ctx({ a: { last_read: T('10:05') }, b: { last_read: T('10:06') }, c: { last_read: T('10:07') } }, three))).toBe('read');
  });

  it('no member list: the read map is the room', () => {
    expect(receiptOf(m1, { viewerId: 'me', members: {}, read: { a: { user: { id: 'a' }, last_read: T('10:01') }, me: { last_read: T('10:00') } } })).toBe('read');
  });

  it('receiptStates covers my messages only', () => {
    const map = receiptStates([m1, line('t', T('10:10'), false), line('m3', T('10:20'))], ctx({ a: { last_read: T('10:10') }, b: { last_read: T('10:30') } }));
    expect([...map.entries()]).toEqual([['m1', 'read'], ['m3', 'sent']]);
  });

  it('progressOf: junk dates are not a read', () => {
    expect(progressOf(m1, { last_read: 'junk' })).toEqual({ read: false, readAt: null, delivered: false, deliveredAt: null });
  });
});

describe('who read sheet', () => {
  it('splits the recipients into read (latest first, with time), delivered, waiting', () => {
    const m = members('a', 'b', 'c', 'd');
    const info = whoRead(line('m1', T('10:00')), ctx({
      a: { last_read: T('10:05') },
      b: { last_read: T('10:20') },
      c: { last_delivered_at: T('10:01') },
    }, m));
    expect(info.read.map((p) => [p.id, p.name, p.at])).toEqual([['b', 'B', T('10:20')], ['a', 'A', T('10:05')]]);
    expect(info.delivered.map((p) => [p.id, p.at])).toEqual([['c', T('10:01')]]);
    expect(info.waiting.map((p) => p.id)).toEqual(['d']);
  });

  it('deliveryReported tells whether Stream sends deliveries at all', () => {
    expect(deliveryReported({ a: { last_read: T('10:00') } })).toBe(false);
    expect(deliveryReported({ a: { last_delivered_at: T('10:00') } })).toBe(true);
  });
});

describe('read avatars', () => {
  const lines = [line('m1', T('10:00')), line('t2', T('10:10'), false, 'a'), line('m3', T('10:20'))];

  it('each member sits once, under the latest message they have read', () => {
    const map = readAvatars(lines, ctx({ a: { last_read: T('10:15') }, b: { last_read: T('10:25') } }));
    expect(map.get('t2')?.all.map((p) => p.id)).toEqual(['a']);
    expect(map.get('m3')?.all.map((p) => p.id)).toEqual(['b']);
    expect(map.has('m1')).toBe(false);
  });

  it(`max ${READ_AVATARS_MAX}, then +N`, () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const read = Object.fromEntries(ids.map((id) => [id, { last_read: T('11:00') }]));
    const got = readAvatars(lines, ctx(read, members(...ids))).get('m3')!;
    expect(got.shown.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(got.extra).toBe(2);
  });

  it('nothing read in the loaded thread: no avatar; never me', () => {
    const map = readAvatars(lines, ctx({ a: { last_read: T('09:00') }, me: { last_read: T('11:00') } }));
    expect(map.size).toBe(0);
  });
});

describe('snapshot + flag + strings', () => {
  it('snapshotReceipts copies so React sees a change after the SDK mutates in place', () => {
    const state = { read: { a: { last_read: T('10:00') } }, members: { a: member('a') } };
    const snap = snapshotReceipts(state);
    expect(snap.read.a).not.toBe(state.read.a);
    expect(snap.read.a).toEqual(state.read.a);
    expect(snapshotReceipts(null)).toEqual({ read: {}, members: {} });
  });

  it('chat_receipts_web is declared and off by default', () => {
    expect(FEATURES.chat_receipts_web.defaultEnabled).toBe(false);
  });

  it('he and en carry the same receipts keys and placeholders', () => {
    const h = he.groupChat.receipts as Record<string, string>;
    const e = en.groupChat.receipts as Record<string, string>;
    expect(Object.keys(h).sort()).toEqual(Object.keys(e).sort());
    const args = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(h)) {
      expect(h[k].trim(), k).not.toBe('');
      expect(args(h[k]), k).toEqual(args(e[k]));
    }
    // Hebrew stays gender-neutral: no "/ת"-style forms.
    expect(Object.values(h).join(' ')).not.toMatch(/\/[א-ת]/);
  });
});
