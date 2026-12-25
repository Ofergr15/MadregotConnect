// @vitest-environment happy-dom
// R134-01 / R134-03: which week the setup opens on, the dates on the send and in its question, and the full send beside
// "send again to N". Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const NOW = '2026-12-20', NEXT = '2026-12-27';
const key = (w: string) => `/api/week-setup?week=${w}`;
const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, posts: [] as Array<Record<string, unknown>>, gets: [] as string[] }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null) => { const r = (k && h.byKey[k]) || {}; return { data: undefined, error: undefined, ...r, isLoading: !!k && !('data' in r) && !('error' in r), mutate: async () => undefined }; },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { WeekSetup } = await import('@/components/week-setup/WeekSetup');
const { WeekSetupGlance } = await import('@/components/week-setup/WeekSetupGlance');

const week = (weekStart: string, status: string, more: object = {}) => ({ data: { weekStart, me: { id: 'c1', admin: true }, plan: { status, newestStatus: status }, readiness: { done: 7, total: 7, missing: [], next: null }, log: [], ...more } });
const failedOne = { watches: { ok: 1, total: 2, failed: [{ id: 'r2', name: 'Runner Two' }] } };
const plain = (s: string | null | undefined) => (s ?? '').replace(/[\u2066-\u2069]/g, '');
const at = (iso: string) => vi.setSystemTime(new Date(`${iso}T10:00:00+02:00`));
const show = async (el = <WeekSetup />) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const buttons = () => Array.from(document.querySelectorAll('button'));
const button = (text: string) => buttons().find((b) => plain(b.textContent).includes(text));
const opened = () => buttons().find((b) => b.className.includes('bg-ink-900') && b.querySelector('bdi'))?.querySelector('bdi')?.textContent;
const click = async (text: string) => { await act(async () => { fireEvent.click(button(text)!); }); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); at('2026-12-25');
  h.byKey = { [key(NOW)]: week(NOW, 'pushed'), [key(NEXT)]: week(NEXT, 'draft') }; h.posts = []; h.gets = [];
  window.history.replaceState(null, '', '/dashboard/week');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') h.posts.push(JSON.parse(init.body!)); else h.gets.push(url);
    return new Response(JSON.stringify({ planId: 'p1', batches: [] }));
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Friday', () => {
  it('the coming week has a plan: opened on it, its dates on the send, and the coach can go back and stays there', async () => {
    await show();
    expect(opened()).toBe('27–2.1');
    expect(button('לשלוח את שבוע 27–2.1 לשעונים')).toBeTruthy();
    await click('השבוע');
    expect(opened()).toBe('20–26.12');
    expect(button('לשלוח שוב לכולם · 20–26.12')).toBeTruthy();
  });
  it('no plan yet, or not read: the week we are in', async () => {
    h.byKey[key(NEXT)] = week(NEXT, 'none');
    await show(); expect(opened()).toBe('20–26.12'); cleanup();
    h.byKey[key(NEXT)] = { error: new Error('x') };
    await show(); expect(opened()).toBe('20–26.12');
  });
  it('still being read: no week is shown yet', async () => {
    delete h.byKey[key(NEXT)];
    await show();
    expect(buttons()).toHaveLength(0);
  });
  it('a link to a week opens that week', async () => {
    window.history.replaceState(null, '', `/dashboard/week?week=${NOW}`);
    await show();
    expect(opened()).toBe('20–26.12');
  });
  it('the card that leads here speaks of the same week', async () => {
    await show(<WeekSetupGlance />);
    expect(document.querySelector('a')?.getAttribute('href')).toBe(`/dashboard/week?week=${NEXT}`);
  });
});

it('Thursday stays on its week, Saturday is on the next', async () => {
  at('2026-12-24'); await show(); expect(opened()).toBe('20–26.12'); cleanup();
  at('2026-12-26'); await show(); expect(opened()).toBe('27–2.1');
});

it('the question before the send says the dates', async () => {
  h.byKey[key(NEXT)] = week(NEXT, 'draft', { readiness: { done: 6, total: 7, missing: ['polls'], next: 'polls' } });
  const ask = vi.fn((_?: string) => false); vi.stubGlobal('confirm', ask); window.confirm = ask;
  await show();
  await click('לשלוח את שבוע');
  expect(plain(ask.mock.calls[0][0])).toMatch(/^שבוע 27–2\.1\. עוד חסר: /);
  expect(h.gets).toEqual([]); expect(h.posts).toEqual([]);
});

describe('somebody is missing', () => {
  it('both sends are there, and the full one goes to everyone', async () => {
    h.byKey[key(NEXT)] = week(NEXT, 'partial', failedOne);
    await show();
    expect(button('לשלוח שוב רק ל־1 · 27–2.1')).toBeTruthy();
    await click('לשלוח שוב לכולם · 27–2.1');
    expect(h.gets).toEqual([`/api/week-setup/watches?week=${NEXT}`]);
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]).not.toHaveProperty('resend');
  });
  it('the full one asks what it always asked; "no" sends nothing', async () => {
    h.byKey[key(NEXT)] = week(NEXT, 'partial', { ...failedOne, readiness: { done: 6, total: 7, missing: ['polls'], next: 'polls' } });
    const ask = vi.fn(() => false); window.confirm = ask;
    await show();
    await click('לשלוח שוב לכולם');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(h.gets).toEqual([]); expect(h.posts).toEqual([]);
  });
});
