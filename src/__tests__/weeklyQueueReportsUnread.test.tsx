// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';

/** R119-08 on the web: the queue whose reports were not read is shown, with a line that a part is missing and a retry. */

const h = vi.hoisted(() => ({ unread: false, mutate: vi.fn(async () => {}) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: () => ({ data: { weekStart: '2026-12-20', weekEnd: '2026-12-26', rows: [], totals: { athletes: 0, pending: 4, missed: 0, reviewed: 0 }, ...(h.unread ? { reportsUnread: true } : {}) }, isLoading: false, error: undefined, mutate: h.mutate }),
}));
const { WeeklyQueue } = await import('@/components/academy/WeeklyQueue');
const open = () => render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem"><WeeklyQueue /></NextIntlClientProvider>);
afterEach(cleanup);

it('read: no line', () => {
  h.unread = false;
  open();
  expect(screen.queryByText(en.loadError.partial)).toBeNull();
});

it('not read: the line, a retry, and the queue itself', () => {
  h.unread = true;
  open();
  expect(screen.getByText(en.loadError.partial)).toBeTruthy();
  expect(screen.getByText('4 pending')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: en.loadError.retry }));
  expect(h.mutate).toHaveBeenCalledTimes(1);
});
