// @vitest-environment happy-dom
/**
 * /chat (task 245) rendered with a stubbed API: the quiet badge on a muted chat, the bell only
 * behind native_chat_mute, the PUT it sends, and the rollback when the server says 503.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import type { ChatList } from '@/lib/group-chat/web';

let flags: Record<string, boolean> = {};
vi.mock('@/lib/features/use-feature', () => ({
  useFeatureState: (k: string) => flags[k] === true,
}));
let list: ChatList;
const mutate = vi.fn(async (next?: ChatList) => { if (next) list = next; });
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => ({ data: key ? list : undefined, error: undefined, isLoading: false, isStale: false, mutate }),
  apiHeaders: vi.fn(async () => ({ 'Content-Type': 'application/json' })),
}));

import GroupChatListPage from '@/app/(app)/chat/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;

const chat = (groupId: string, unread: number, muted: boolean) => ({
  groupId, name: `קבוצה ${groupId}`, channelId: `c-${groupId}`, lastText: 'היי', lastAuthorId: 'x', lastAuthorName: 'Dana Levi',
  lastAt: '2026-11-28T09:00:00Z', unread, lastReadByOthers: null, muted,
});

async function render() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const paint = () => root!.render(
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><GroupChatListPage /></NextIntlClientProvider>,
  );
  await act(async () => { paint(); });
  return { host, repaint: async () => { await act(async () => { paint(); }); } };
}

beforeEach(() => {
  flags = { native_pack_chat: true };
  list = { chats: [chat('a', 4, false), chat('b', 7, true)], unreadTotal: 4, streamError: null };
  mutate.mockClear();
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

describe('/chat list', () => {
  it('muted chat: grey quiet badge with its count; the header total leaves it out', async () => {
    const { host } = await render();
    const quiet = host.querySelector('[data-quiet]');
    // The visible count; the screen reader gets the sentence in the sr-only span (task 262).
    expect(quiet?.querySelector('[aria-hidden]')?.textContent).toBe('7');
    expect(quiet?.querySelector('.sr-only')?.textContent).toContain('7');
    expect(quiet?.className).toContain('text-ink-400');
    expect(host.querySelector('h1')?.parentElement?.textContent).toContain('4');
    expect(host.querySelectorAll('a[href^="/chat/"]').length).toBe(2);
  });

  it('no bell while native_chat_mute is off; the page is closed while native_pack_chat is off', async () => {
    let r = await render();
    expect(r.host.querySelector('button[aria-pressed]')).toBeNull();
    act(() => root?.unmount());
    flags = {};
    r = await render();
    expect(r.host.textContent).toContain(he.groupChat.off);
  });

  it('the bell PUTs the toggle for this member and rolls back on 503', async () => {
    flags.native_chat_mute = true;
    const fetchMock = vi.fn(async () => new Response('{}', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const { host, repaint } = await render();
    const bell = host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[0];
    expect(bell.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { bell.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(fetchMock).toHaveBeenCalledWith('/api/group-chat/mute', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ groupId: 'a', muted: true }) }));
    // optimistic flip, then the rollback after the 503
    expect(mutate.mock.calls.map((c) => (c[0] as ChatList).chats[0].muted)).toEqual([true, false]);
    await repaint();
    expect(host.textContent).toContain(he.groupChat.muteFail.unavailable);
    expect(list.chats[0].muted).toBe(false);
  });
});
