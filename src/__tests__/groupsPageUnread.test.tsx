// @vitest-environment happy-dom
// The packs page: packs or a board that were not read are said, never "no packs", "0 km" or "no activity".
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, retried: [] as string[], opts: {} as Record<string, unknown> }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null, o?: unknown) => {
    if (k) h.opts[k] = o;
    const r = (k && h.byKey[k]) || {};
    return { data: undefined, error: undefined, ...r, isLoading: !!k && !('data' in r) && !('error' in r), mutate: async () => { h.retried.push(k!); } };
  },
}));
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { default: Page } = await import('@/app/(app)/dashboard/groups/page');
const FAILED = { error: new Error('500') };
const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const text = () => document.body.textContent!;
const buttons = () => Array.from(document.querySelectorAll('button'));
const click = async (label: string) => { await act(async () => { fireEvent.click(buttons().find((b) => b.textContent!.includes(label))!); }); };
const retry = () => click(he.loadError.retry);
beforeEach(() => { h.byKey = {}; h.retried = []; h.opts = {}; });
afterEach(cleanup);

const t = he.groups;
const G = { id: 'g1', name: 'Pack 1', paceOffsetSeconds: 0, level: 'medium', athleteCount: 0, athletes: [] };
const BOARD = '/api/groups/leaderboard';
it('the packs were not read: said with a retry', async () => {
  h.byKey['/api/groups'] = FAILED;
  await show(<Page />);
  expect(text()).toContain(he.loadError.title);
  expect(text()).not.toContain(t.noGroups);
  await retry();
  expect(h.retried).toEqual(['/api/groups']);
});
it('who has a watch was not read: nobody is called "not connected"', async () => {
  const withRunner = { groups: [{ ...G, athleteCount: 1, athletes: [{ id: 'a1', name: 'Runner One', email: 'one@example.test', status: 'active', hasGarmin: false }] }] };
  h.byKey[BOARD] = { data: {} };
  h.byKey['/api/groups'] = { data: { ...withRunner, garminUnread: true } };
  await show(<Page />);
  expect(text()).toContain('Runner One');
  expect(text()).not.toContain(t.notConnected);
  expect(text()).toContain(he.loadError.partial);
  await retry();
  expect(h.retried).toEqual(['/api/groups']);
  cleanup();
  h.byKey['/api/groups'] = { data: withRunner };
  await show(<Page />);
  expect(text()).toContain(t.notConnected);
});
it('the board was not read: said in both views, and the packs stay', async () => {
  h.byKey['/api/groups'] = { data: { groups: [G] } }; h.byKey[BOARD] = FAILED;
  await show(<Page />);
  for (const view of [t.byGroup, t.overall]) {
    await click(view);
    expect(text()).toContain(he.loadError.title);
    for (const s of [t.noActivities, t.noActivityData, t.kmTotal]) expect(text()).not.toContain(s);
  }
  expect(buttons().some((b) => b.textContent!.includes(t.runners))).toBe(true);
  await retry();
  expect(h.retried).toEqual([BOARD]);
});
it('the board is still being read: no "no activity" yet', async () => {
  h.byKey['/api/groups'] = { data: { groups: [G] } };
  await show(<Page />);
  expect(text()).not.toContain(t.noActivities);
  expect(text()).not.toContain(he.loadError.title);
});
it('read and empty stays as it was', async () => {
  h.byKey['/api/groups'] = { data: { groups: [G] } }; h.byKey[BOARD] = { data: {} };
  await show(<Page />);
  expect(text()).toContain(t.noActivities);
});
