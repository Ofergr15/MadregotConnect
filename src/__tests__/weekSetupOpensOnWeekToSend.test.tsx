// @vitest-environment happy-dom
// R134-01 / R134-03: which week the setup opens on, the dates on the send and in its question, and the full send beside
// "send again to N". Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { ASK_DAY, askedDayBody } from '@/lib/plans/bad-day';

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

const week = (weekStart: string, status: string, more: object = {}) => ({ data: { weekStart, me: { id: 'c1', admin: true }, plan: { status, newestStatus: status, delivered: status !== 'none' && status !== 'draft' }, readiness: { done: 7, total: 7, missing: [], next: null }, log: [], ...more } });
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

describe('a full send that also publishes a draft', () => {
  const w = he.weekSetup;
  const plan = (status: string, newestStatus: string, more: object = {}) => ({ plan: { status, newestStatus, delivered: status === 'pushed', ...more } });
  const missing = { readiness: { done: 6, total: 7, missing: ['polls'], next: 'polls' } };
  const send = async (more: object, name = 'לשלוח את שבוע', yes = false) => {
    h.byKey[key(NEXT)] = week(NEXT, 'draft', more);
    const ask = vi.fn((_?: string) => yes); vi.stubGlobal('confirm', ask); window.confirm = ask;
    await show(); await click(name);
    return ask.mock.calls.map((c) => plain(c[0]));
  };
  it('a newer draft beside the sent week, and a sent week that is a draft again: each said, and "no" sends nothing', async () => {
    expect(await send(plan('pushed', 'draft'))).toEqual([`${w.watchesSendsNewerDraft}\nלשלוח את שבוע 27–2.1 לשעונים?`]);
    cleanup();
    expect(await send(plan('draft', 'draft', { draftAgain: true }))).toEqual([`${w.watchesSendsDraft}\nלשלוח את שבוע 27–2.1 לשעונים?`]);
    expect(h.gets).toEqual([]); expect(h.posts).toEqual([]);
  });
  it('something is missing too: one question with both, and "yes" sends', async () => {
    const asked = await send({ ...plan('pushed', 'draft'), ...missing }, undefined, true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(w.watchesSendsNewerDraft);
    expect(asked[0]).toContain('עוד חסר: ');
    expect(h.posts).toHaveLength(1);
  });
  it('an ordinary send asks nothing new: a first draft, a sent week again, and only those who did not get it', async () => {
    expect(await send(plan('draft', 'draft'))).toEqual([]); cleanup();
    expect(await send(plan('pushed', 'pushed'), 'לשלוח שוב לכולם')).toEqual([]); cleanup();
    expect(await send({ ...plan('pushed', 'pushed'), ...failedOne }, 'לשלוח שוב רק ל')).toEqual([]);
    expect(h.posts).toHaveLength(3);
  });
});

describe('published, and the watches', () => {
  const w = he.weekSetup;
  const shown = async (delivered: boolean | null, more: object = {}) => {
    h.byKey[key(NEXT)] = week(NEXT, 'pushed', { plan: { status: 'pushed', newestStatus: 'pushed', delivered }, readiness: { done: 6, total: 7, missing: ['watches'], next: 'watches' }, ...more });
    await show();
    return plain(document.body.textContent);
  };
  it('to the app alone: not "on the watches", and the send is a first one', async () => {
    const text = await shown(false);
    expect(text).toContain(w.plan_published);
    expect(button('לשלוח את שבוע 27–2.1 לשעונים')).toBeTruthy();
    expect(button('לשלוח שוב')).toBeFalsy();
  });
  it('a record of people who have it, with no delivery of this plan: not counted', async () => {
    const text = await shown(false, failedOne);
    expect(text).toContain(w.plan_published);
    expect(text).not.toContain('1/2');
    expect(button('לשלוח שוב')).toBeFalsy();
  });
  it('a sent week edited since is a draft: who has it and who does not is still said', async () => {
    h.byKey[key(NEXT)] = week(NEXT, 'draft', { watches: { ok: 14, total: 16, failed: [{ id: 'r2', name: 'Runner Two' }, { id: 'r3', name: 'Other Three' }] } });
    await show();
    const text = plain(document.body.textContent);
    expect(text).toContain(w.watchesHave.replace('{ok}', '14').replace('{total}', '16'));
    expect(text).not.toContain(w.plan_draft);
    for (const name of ['Runner', 'Other']) expect(text).toContain(name);
  });
  it('not read: "not known", and nothing to send with, with a record of a send or without', async () => {
    for (const more of [{}, failedOne]) {
      const text = await shown(null, more);
      expect(text).toContain(w.plan_unknown);
      expect(text).toContain(w.miss_watches_unknown);
      expect(text).not.toContain(w.miss_watches);
      expect(text).not.toContain('Runner');
      expect(button('לשלוח')).toBeFalsy();
      expect(button(w.watchesReadAgain)).toBeTruthy();
      cleanup();
    }
    await show(<WeekSetupGlance />);
    expect(document.body.textContent).toContain(w.miss_watches_unknown);
  });
});

describe('the server stops the send', () => {
  const answers = async (status: number, body: object) => {
    vi.stubGlobal('fetch', vi.fn(async (_: string, init?: { method?: string }) => (init?.method === 'POST'
      ? new Response(JSON.stringify(body), { status }) : new Response(JSON.stringify({ planId: 'p1', batches: [] })))));
    h.byKey[key(NEXT)] = week(NEXT, 'pushed', { plan: { status: 'pushed', newestStatus: 'pushed', delivered: false } });
    await show();
    await click('לשלוח את שבוע');
    return plain(document.body.textContent);
  };
  it('a workout with no known day: the coach reads which one', async () => {
    const no = askedDayBody({ workouts: [{ name: `אימון ספיד · ${ASK_DAY}`, dayOfWeek: 3 }] }, 'send')!;
    const text = await answers(400, no);
    expect(text).toContain(no.error);
    expect(text).not.toContain(he.weekSetup.failed);
  });
  it('any other refusal: as before', async () => {
    expect(await answers(400, { error: 'internal words' })).toContain(he.weekSetup.failed);
    expect(document.body.textContent).not.toContain('internal words');
  });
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
