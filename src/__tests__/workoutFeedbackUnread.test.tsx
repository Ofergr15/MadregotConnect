// @vitest-environment happy-dom
// The coach's workout feedback: a list that was not read is said, never "0 waiting" and never a skeleton for good.
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { WAITING_DAYS } from '@/lib/feedback/waiting';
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
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { default: Page } = await import('@/app/(app)/dashboard/workout-feedback/page');
const FAILED = { error: new Error('500') };
const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const text = () => document.body.textContent!;
const buttons = () => Array.from(document.querySelectorAll('button'));
const click = async (label: string) => { await act(async () => { fireEvent.click(buttons().find((b) => b.textContent!.includes(label))!); }); };
const retry = () => click(he.loadError.retry);
beforeEach(() => { h.byKey = {}; h.retried = []; h.opts = {}; });
afterEach(cleanup);

const KEY = '/api/workout-feedback?list=1&days=';
it('not read: said with a retry, and no number on the tabs', async () => {
  for (const d of [7, 30, WAITING_DAYS, 90]) h.byKey[KEY + d] = FAILED;
  await show(<Page />);
  expect(text()).toContain(he.loadError.title);
  expect(text()).not.toMatch(/(מחכים לך|ענית) · \d/);
  await retry();
  expect(h.retried).toHaveLength(1);
});
it('still being read: no number yet, and not failed', async () => {
  await show(<Page />);
  expect(text()).not.toMatch(/מחכים לך · \d/);
  expect(text()).not.toContain(he.loadError.title);
});
it('"all": the range that was not read is said, and the last range is not shown in its place', async () => {
  for (const d of [7, 30, WAITING_DAYS, 90]) h.byKey[KEY + d] = { data: { items: [] } };
  h.byKey[`${KEY}7`] = FAILED;
  await show(<Page />);
  expect(text()).toContain('מחכים לך · 0');
  await click('הכל'); await click('7 ימים');
  expect(text()).toContain(he.loadError.title);
  expect(h.opts[`${KEY}7`]).toMatchObject({ keepPreviousData: false });
  await retry();
  expect(h.retried).toEqual([`${KEY}7`]);
});
it('read and empty stays "nobody is waiting"', async () => {
  for (const d of [7, 30, WAITING_DAYS, 90]) h.byKey[KEY + d] = { data: { items: [] } };
  await show(<Page />);
  expect(text()).toContain('אף אחד לא מחכה לתשובה');
});
it('older answers were left out: said on each tab, and not when nothing was', async () => {
  for (const d of [7, 30, WAITING_DAYS, 90]) h.byKey[KEY + d] = { data: { items: [], truncated: true } };
  await show(<Page />);
  expect(text()).toContain(he.feedbackInbox.truncated);
  await click('הכל');
  expect(text()).toContain(he.feedbackInbox.truncated);
  h.byKey[`${KEY}7`] = { data: { items: [] } };
  await click('7 ימים');
  expect(text()).not.toContain(he.feedbackInbox.truncated);
});
