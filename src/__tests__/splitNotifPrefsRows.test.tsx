// @vitest-environment happy-dom
/**
 * S21 on the website: new photos and the week summary each have a row of their own on the notification settings, with the
 * app's words, under the switch each came out of. The screen runs on real SWR against a small server that keeps one saved
 * map and answers with the real rules of lib/notifications/prefs.ts, so "follows until chosen" is the server's own rule.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import useSWR, { SWRConfig } from 'swr';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { mergeWithDefaults, splitChoices, type SavedPrefs } from '@/lib/notifications/prefs';

vi.mock('@/lib/api', () => ({
  useApi: (key: string | null, config: object) =>
    useSWR(key, async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    }, { ...config, shouldRetryOnError: false }),
  apiHeaders: async () => ({ Authorization: 'Bearer t' }),
}));
vi.mock('@/lib/client-log', () => ({ logClient: vi.fn() }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAcademyMember: false, isStaffView: false, traineeV2: false }) }));
vi.mock('@/components/stories/StoryPrefsSection', () => ({ StoryPrefsSection: () => null }));

import { NotificationPrefs } from '@/components/NotificationPrefs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Split = 'photos' | 'week_summary';
const PAIRS: [Split, 'news' | 'achievements'][] = [['photos', 'news'], ['week_summary', 'achievements']];
const label = (key: string, m: typeof he = he) => (m.notificationPrefs.categories as Record<string, string>)[key];

let saved: SavedPrefs;
let isStaff: boolean;
let hasSplit: boolean;
let puts: { category: string; enabled: boolean }[];
/** What a save meets: the server, a refusal, or no network at all (then the refetch fails too). */
let network: 'ok' | 'refused' | 'offline';

const answer = () => new Response(JSON.stringify({
  prefs: { ...mergeWithDefaults(saved, isStaff), ...(hasSplit ? splitChoices(saved as Record<string, unknown>, isStaff) : {}) }, isStaff,
}), { status: 200 });
const server = async (_url: string, init?: RequestInit) => {
  if (network === 'offline') throw new TypeError('no network');
  if (init?.method !== 'PUT') return answer();
  const body = JSON.parse(String(init.body)) as { category: Split; enabled: boolean };
  puts.push({ category: body.category, enabled: body.enabled });
  if (network === 'refused') return new Response('no', { status: 500 });
  saved = { ...saved, [body.category]: body.enabled };
  return answer();
};

let root: Root;
let host: HTMLDivElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const open = async (locale: 'he' | 'en' = 'he') => {
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
          <NotificationPrefs athleteId="me" />
        </NextIntlClientProvider>
      </SWRConfig>,
    );
  });
  await settle();
};
const sw = (key: string) => host.querySelector<HTMLElement>(`[role="switch"][aria-label="${label(key)}"]`);
const on = (key: string) => sw(key)?.getAttribute('aria-checked');
const tap = async (key: string) => { await act(async () => { sw(key)!.click(); }); await settle(); };
const order = () => [...host.querySelectorAll('[role="switch"]')].map((e) => e.getAttribute('aria-label'));

beforeEach(() => {
  saved = {}; isStaff = false; hasSplit = true; puts = []; network = 'ok';
  vi.stubGlobal('fetch', vi.fn(server));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('the two rows', () => {
  it("the app's words, each under the switch it came out of", async () => {
    await open();
    expect(label('photos')).toBe('תמונות חדשות');
    expect(label('week_summary')).toBe('סיכום השבוע');
    const rows = order();
    for (const [split, source] of PAIRS) expect(rows.indexOf(label(split))).toBe(rows.indexOf(label(source)) + 1);
    expect(host.textContent).toContain('תמונות מהאימונים ותמונות שלך');
    expect(host.textContent).toContain('כשסיכום הריצות של השבוע מוכן');
  });

  it('in English too', async () => {
    await open('en');
    for (const [split] of PAIRS) expect(order()).toContain(label(split, en as unknown as typeof he));
  });

  it('a server that does not know them: no rows, also after a change', async () => {
    hasSplit = false;
    await open();
    await tap('news');
    expect(on('news')).toBe('false');
    for (const [split] of PAIRS) expect(sw(split)).toBeNull();
  });
});

describe.each(PAIRS)('%s, out of %s', (split, source) => {
  it('never chosen: shows what the wider switch says and moves with it', async () => {
    saved = { [source]: false };
    await open();
    expect(on(split)).toBe('false');
    await tap(source);
    expect([on(source), on(split)]).toEqual(['true', 'true']);
    await tap(source);
    expect([on(source), on(split)]).toEqual(['false', 'false']);
    expect(saved).not.toHaveProperty(split); // looking and following is not choosing
  });

  it('a tap saves this switch alone, and from then on it stays where it was put', async () => {
    await open();
    await tap(split);
    expect(puts).toEqual([{ category: split, enabled: false }]);
    expect([on(source), on(split)]).toEqual(['true', 'false']);
    await tap(source);
    await tap(source);
    expect([on(source), on(split)]).toEqual(['true', 'false']);
  });

  it('a choice made in the app is shown', async () => {
    saved = { [source]: false, [split]: true };
    await open();
    expect([on(source), on(split)]).toEqual(['false', 'true']);
  });

  it.each(['refused', 'offline'] as const)('a save that failed (%s): said, and the switch goes back', async (how) => {
    await open();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    network = how;
    await tap(split);
    expect([on(source), on(split)]).toEqual(['true', 'true']);
    expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(saved).toEqual({});
    network = 'ok'; // the next try clears the words
    await tap(split);
    expect(on(split)).toBe('false');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

it('staff keep their own row after a change', async () => {
  isStaff = true;
  await open();
  await tap('photos');
  expect(sw('management')).not.toBeNull();
});
