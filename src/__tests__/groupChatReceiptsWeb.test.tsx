// @vitest-environment happy-dom
/**
 * The web group chat thread with chat_receipts_web on and off, against a fake Stream channel: the
 * ticks (with their spoken state) only on my messages, the read avatars with "+N", the who-read sheet
 * opening from the ticks by keyboard, and a read event repainting without re-marking the channel read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

let flags: Record<string, boolean> = {};
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: (k: string) => flags[k] === true }));
vi.mock('@/lib/api', () => ({ apiHeaders: vi.fn(async () => ({ Authorization: 'Bearer t' })) }));
// The real sheet is vaul (lazy, portal, focus trap); here it is a plain dialog with the same props.
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children, trailingAction }: { open: boolean; title?: React.ReactNode; children: React.ReactNode; trailingAction?: React.ReactNode }) =>
    (open ? <div role="dialog" aria-modal="true"><h2>{title}</h2>{trailingAction}{children}</div> : null),
}));

const T = (hhmm: string) => new Date(`2026-12-15T${hhmm}:00.000Z`);
type Handler = () => void;
const handlers = new Map<string, Handler[]>();
const markRead = vi.fn(async () => ({}));
const user = (id: string, name: string) => ({ id, name: `${name} · רץ`, image: null });
const state = {
  messages: [] as unknown[],
  members: {} as Record<string, unknown>,
  read: {} as Record<string, unknown>,
};
const channel = {
  state,
  watch: vi.fn(async () => ({})),
  markRead,
  stopWatching: vi.fn(async () => ({})),
  on: (ev: string, fn: Handler) => {
    handlers.set(ev, [...(handlers.get(ev) ?? []), fn]);
    return { unsubscribe: () => handlers.set(ev, (handlers.get(ev) ?? []).filter((f) => f !== fn)) };
  },
};
const client = { channel: () => channel };
vi.mock('@/lib/stream/client', () => ({ useConnectedStreamClient: () => client }));

import { GroupChatThread } from '@/components/group-chat/GroupChatThread';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;

const ROOM = ['me', 'a', 'b', 'c', 'd', 'e'];
let facts: { people: string[]; adults: boolean; off: string[] } | undefined;

async function mount(locale: 'he' | 'en' = 'he') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <GroupChatThread tokenData={{} as never} groupId="g1" channelId="c1" viewerId="me" receipts={facts} />
      </NextIntlClientProvider>,
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

const fire = async (ev: string) => { await act(async () => { (handlers.get(ev) ?? []).forEach((f) => f()); }); };

beforeEach(() => {
  flags = { chat_receipts_web: true };
  facts = { people: ROOM, adults: true, off: [] };
  handlers.clear();
  markRead.mockClear();
  const people = ['a', 'b', 'c', 'd', 'e'];
  state.members = Object.fromEntries(['me', ...people].map((id) => [id, { user_id: id, user: user(id, id.toUpperCase()), created_at: T('08:00') }]));
  state.messages = [
    { id: 'm1', text: 'שלום', type: 'regular', created_at: T('10:00'), user: user('me', 'Me') },
    { id: 't2', text: 'היי', type: 'regular', created_at: T('10:10'), user: user('a', 'A') },
    { id: 'm3', text: 'מה נשמע', type: 'regular', created_at: T('10:20'), user: user('me', 'Me') },
  ];
  // Everyone read m1; four of five read m3; a stopped at its own t2.
  state.read = {
    me: { user: user('me', 'Me'), last_read: T('10:30') },
    a: { user: user('a', 'A'), last_read: T('10:12') },
    b: { user: user('b', 'B'), last_read: T('10:25') },
    c: { user: user('c', 'C'), last_read: T('10:25') },
    d: { user: user('d', 'D'), last_read: T('10:25') },
    e: { user: user('e', 'E'), last_read: T('10:26') },
  };
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

const R = he.groupChat.receipts;

describe('group chat receipts on the web', () => {
  it('flag off: no ticks, no avatars, no read listeners', async () => {
    flags = {};
    const host = await mount();
    expect(host.querySelectorAll('[data-receipt]').length).toBe(0);
    expect(host.querySelector('[data-testid="read-avatars"]')).toBeNull();
    expect(handlers.has('message.read')).toBe(false);
  });

  it('flag on: blue ✓✓ on the message all read, ✓ on the one not everyone read, nothing on theirs', async () => {
    const host = await mount();
    const items = host.querySelectorAll('li');
    expect(items[0].querySelector('[data-receipt]')?.getAttribute('data-receipt')).toBe('read');
    expect(items[1].querySelector('[data-receipt]')).toBeNull();
    expect(items[2].querySelector('[data-receipt]')?.getAttribute('data-receipt')).toBe('sent');
    const btn = items[0].querySelector('button[aria-haspopup="dialog"]')!;
    expect(btn.getAttribute('aria-label')).toBe(`${R.stateRead}. ${R.open.replace('{state}. ', '')}`);
    expect(items[0].querySelector('[data-receipt="read"]')?.getAttribute('class')).toContain('34B7F1');
  });

  it('English labels for the tick states', async () => {
    const host = await mount('en');
    const labels = [...host.querySelectorAll('button[aria-haspopup="dialog"]')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual(['Read. Message info and who read it', 'Sent. Message info and who read it']);
  });

  it('read avatars: up to 3 under the latest message read, then +N; a under its own last read', async () => {
    const host = await mount();
    const items = host.querySelectorAll('li');
    const under3 = items[2].querySelector('[data-testid="read-avatars"]')!;
    expect(under3.textContent).toContain('+1');
    expect(under3.getAttribute('aria-label')).toContain('B, C, D');
    expect(under3.getAttribute('role')).toBe('img');
    expect(items[1].querySelector('[data-testid="read-avatars"]')?.getAttribute('aria-label')).toContain('A');
    expect(items[0].querySelector('[data-testid="read-avatars"]')).toBeNull();
  });

  it('the ticks open the who-read sheet (a real button, so Enter/Space work) and Close shuts it', async () => {
    const host = await mount();
    const btn = host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')[1];
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.type).toBe('button');
    await act(async () => { btn.click(); });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(R.title);
    expect(dialog.textContent).toContain(R.readBy);
    expect(dialog.textContent).toContain(R.waiting);
    const sheet = dialog.querySelector('[data-testid="who-read"]')!;
    const sections = sheet.querySelectorAll('section');
    expect(sections[0].querySelectorAll('li').length).toBe(4); // b, c, d, e read m3
    expect(sections[sections.length - 1].textContent).toContain('A'); // a is still waiting
    const close = [...dialog.querySelectorAll('button')].find((b) => b.textContent === R.close)!;
    await act(async () => { close.click(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('a read event repaints the ticks and does not mark the channel read again', async () => {
    const host = await mount();
    const before = markRead.mock.calls.length;
    state.read = { ...state.read, a: { user: user('a', 'A'), last_read: T('10:40') } };
    await fire('message.read');
    expect(host.querySelectorAll('li')[2].querySelector('[data-receipt]')?.getAttribute('data-receipt')).toBe('read');
    expect(markRead.mock.calls.length).toBe(before);
  });

  it('no facts, somebody they do not cover, or more than 8: one tick on mine, nothing to open, nobody\'s name', async () => {
    const one = (host: HTMLElement) => {
      expect([...host.querySelectorAll('[data-receipt]')].map((g) => g.getAttribute('data-receipt'))).toEqual(['sent', 'sent']);
      expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
      expect(host.querySelector('[data-testid="read-avatars"]')).toBeNull();
      act(() => root?.unmount()); root = null;
    };
    facts = undefined; one(await mount());
    facts = { people: ROOM.slice(0, 5), adults: true, off: [] }; one(await mount());
    const more = ['f', 'g', 'h'];
    for (const id of more) state.members[id] = { user_id: id, user: user(id, id), created_at: T('08:00') };
    facts = { people: [...ROOM, ...more], adults: true, off: [] }; one(await mount());
  });

  it('who turned it off is not shown as having read, and sees nobody\'s reading', async () => {
    facts = { people: ROOM, adults: true, off: ['b'] };
    let host = await mount();
    expect(host.querySelectorAll('li')[0].querySelector('[data-receipt]')?.getAttribute('data-receipt')).toBe('sent');
    expect([...host.querySelectorAll('[data-testid="read-avatars"]')].map((x) => x.getAttribute('aria-label')).join()).not.toContain('B');
    act(() => root?.unmount()); root = null;
    facts = { people: ROOM, adults: true, off: ['me'] };
    host = await mount();
    expect(host.querySelector('[data-receipt="read"]')).toBeNull();
    expect(host.querySelector('[data-testid="read-avatars"]')).toBeNull();
  });

  it('grey ✓✓ once everyone has it but not everyone read it', async () => {
    state.read = { ...state.read, a: { user: user('a', 'A'), last_read: T('10:12'), last_delivered_at: T('10:21') } };
    const host = await mount();
    const g = host.querySelectorAll('li')[2].querySelector('[data-receipt]')!;
    expect(g.getAttribute('data-receipt')).toBe('delivered');
    expect(g.getAttribute('class')).toContain('text-ink-400');
  });
});
