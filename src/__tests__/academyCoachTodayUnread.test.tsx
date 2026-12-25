// @vitest-environment happy-dom
// The academy coach's today: messages that were not read are said, never "nobody wrote"; a failed refresh keeps the day.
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
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { AcademyCoachToday } = await import('@/components/management/AcademyCoachToday');
const FAILED = { error: new Error('500') };
const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const text = () => document.body.textContent!;
const buttons = () => Array.from(document.querySelectorAll('button'));
const click = async (label: string) => { await act(async () => { fireEvent.click(buttons().find((b) => b.textContent!.includes(label))!); }); };
const retry = () => click(he.loadError.retry);
beforeEach(() => { h.byKey = {}; h.retried = []; h.opts = {}; });
afterEach(cleanup);

const DAY = '/api/academy/coach-today', INBOX = '/api/academy/threads/inbox';
const day = { today: '2026-12-25', trainees: [], events: [] };
it('the messages were not read: said, and the retry reads them', async () => {
  h.byKey[DAY] = { data: day }; h.byKey[INBOX] = FAILED;
  await show(<AcademyCoachToday />);
  expect(text()).toContain(he.loadError.partial);
  await retry();
  expect(h.retried).toContain(INBOX);
});
it.each(['degraded', 'unmigrated'])('the route answered "%s": the note, the rows that did arrive, and the retry reads the messages', async (flag) => {
  h.byKey[DAY] = { data: day }; h.byKey[INBOX] = { data: { rows: [], [flag]: true } };
  await show(<AcademyCoachToday />);
  expect(text()).toContain(he.loadError.partial);
  await retry();
  expect(h.retried).toContain(INBOX);
  cleanup();
  h.byKey[INBOX] = { data: { rows: [{ athleteId: 'a1', name: 'Runner One', unreadCount: 1, reason: 'awaiting_reply', lastTraineeMessageAt: '2026-12-25T08:00:00Z', lastFromTrainee: true, lastText: 'hello' }], [flag]: true } };
  await show(<AcademyCoachToday />);
  expect(text()).toContain('Runner One');
  expect(text()).toContain(he.loadError.partial);
});
it('the day was not read: said with a retry', async () => {
  h.byKey[DAY] = FAILED; h.byKey[INBOX] = { data: { rows: [] } };
  await show(<AcademyCoachToday />);
  expect(text()).toContain(he.management.loadFailed);
  await retry();
  expect(h.retried).toEqual([DAY]);
});
it('a failed refresh keeps the day that was read', async () => {
  h.byKey[DAY] = { data: day, ...FAILED }; h.byKey[INBOX] = { data: { rows: [] } };
  await show(<AcademyCoachToday />);
  expect(text()).toContain(he.management.allGood);
  expect(text()).not.toContain(he.management.loadFailed);
});
it('nobody wrote: no note', async () => {
  h.byKey[DAY] = { data: day }; h.byKey[INBOX] = { data: { rows: [] } };
  await show(<AcademyCoachToday />);
  expect(text()).not.toContain(he.loadError.partial);
});
