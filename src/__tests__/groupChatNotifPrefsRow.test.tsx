// @vitest-environment happy-dom
/**
 * Q-021: the "group chat" switch on the notification settings screen. The server sends the
 * `group_chat` key only while group_chat_notif_kind is on, so no key = no row; a tap saves
 * `group_chat` alone and leaves the `teammates` switch where it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

let prefs: Record<string, boolean> = {};
const mutate = vi.fn();
vi.mock('@/lib/api', () => ({
  useApi: () => ({ data: { prefs, isStaff: false }, mutate }),
  apiHeaders: async () => ({ Authorization: 'Bearer t' }),
}));
vi.mock('@/lib/client-log', () => ({ logClient: vi.fn() }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAcademyMember: false, isStaffView: false, traineeV2: false }) }));
vi.mock('@/components/stories/StoryPrefsSection', () => ({ StoryPrefsSection: () => null }));

import { NotificationPrefs } from '@/components/NotificationPrefs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const BASE = { workouts: true, coach: true, achievements: true, program: true, teammates: true, news: true, events: true, management: true };
const LABEL = { he: he.notificationPrefs.categories.group_chat, en: en.notificationPrefs.categories.group_chat };
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
let root: Root;
let host: HTMLDivElement;

const render = (locale: 'he' | 'en' = 'he') => act(async () => {
  root.render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <NotificationPrefs athleteId="me" />
    </NextIntlClientProvider>,
  );
});
const toggle = (label: string) => host.querySelector<HTMLElement>(`[role="switch"][aria-label="${label}"]`);

beforeEach(() => {
  mutate.mockClear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('NotificationPrefs — the group chat row', () => {
  it('flag off (no key in the answer): no row, the other switches as before', async () => {
    prefs = { ...BASE };
    await render();
    expect(toggle(LABEL.he)).toBeNull();
    expect(toggle(he.notificationPrefs.categories.teammates)).not.toBeNull();
  });

  it.each(['he', 'en'] as const)('flag on: its own switch, showing the saved value (%s)', async (locale) => {
    prefs = { ...BASE, group_chat: false };
    await render(locale);
    expect(toggle(LABEL[locale])?.getAttribute('aria-checked')).toBe('false');
  });

  it('a tap saves group_chat only', async () => {
    prefs = { ...BASE, group_chat: true };
    await render();
    await act(async () => { toggle(LABEL.he)!.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/athletes/notification-prefs');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({ athleteId: 'me', category: 'group_chat', enabled: false });
    expect(mutate).toHaveBeenCalledWith({ prefs: { ...BASE, group_chat: false }, isStaff: false }, false);
  });
});
