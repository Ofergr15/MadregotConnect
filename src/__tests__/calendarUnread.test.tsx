// @vitest-environment happy-dom
// The events screen: a month, or the races on the map, that was not read is said. It was "no events this day" and "no
// upcoming races". The real page; made-up events only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

type Read = { data?: unknown; error?: unknown; isLoading: boolean };
const h = vi.hoisted(() => ({ month: { isLoading: true } as unknown, races: { isLoading: true } as unknown, asked: [] as string[], config: undefined as unknown }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null, config?: unknown) => {
    const races = !!key?.includes('kind=race');
    if (key && !races && key.startsWith('/api/events')) h.config = config;
    return { ...((races ? h.races : h.month) as object), mutate: async () => { h.asked.push(races ? 'races' : 'month'); } };
  },
}));
vi.mock('@/components/events/EventSheet', async (orig) => ({ ...(await orig<object>()), EventSheet: () => null }));
vi.mock('@/lib/leaflet', () => ({ loadLeaflet: () => new Promise(() => {}) }));
import CalendarPage from '@/app/(app)/dashboard/calendar/page';

const failed = he.loadError.title, none = he.calendar.noEventsThisDay, noRaces = he.calendar.noUpcomingRaces;
const FAILED: Read = { error: new Error('500'), isLoading: false };
const open = (map = false) => {
  const p = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><CalendarPage /></NextIntlClientProvider>);
  if (map) fireEvent.click(p.getByText(he.calendar.viewMap));
  return p;
};
beforeEach(() => { h.month = { data: { events: [] }, isLoading: false }; h.races = { data: { events: [] }, isLoading: false }; h.asked = []; });
afterEach(cleanup);

it.each<[string, Read]>([['failed', FAILED], ['came without its list', { data: { error: 'x' }, isLoading: false }], ['came empty', { data: null, isLoading: false }]])('a month that %s: said, and tried again', async (_, read) => {
  h.month = read;
  const p = open();
  expect(p.getByText(failed)).toBeTruthy();
  expect(p.queryByText(none)).toBeNull();
  await act(async () => { p.getByText(he.loadError.retry).click(); });
  expect(h.asked).toEqual(['month']);
});
it('a month on its way says neither, and the month before is not kept for it', () => {
  h.month = { isLoading: true };
  const p = open();
  expect([p.queryByText(failed), p.queryByText(none)]).toEqual([null, null]);
  expect(h.config).toEqual({ keepPreviousData: false });
});
it('a day with no events, as before', () => {
  const p = open();
  expect(p.getByText(none)).toBeTruthy();
  expect(p.queryByText(failed)).toBeNull();
});
it('a good month stays when a later read fails', () => {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  h.month = { data: { events: [{ id: 'e', name: 'Demo talk', kind: 'lecture', date, status: 'published' }] }, error: new Error('500'), isLoading: false };
  const p = open();
  expect(p.getByText('Demo talk')).toBeTruthy();
  expect(p.queryByText(failed)).toBeNull();
});
it('the races on the map: failed, on their way, none', async () => {
  h.races = FAILED;
  let p = open(true);
  expect(p.getByText(failed)).toBeTruthy();
  expect(p.queryByText(noRaces)).toBeNull();
  await act(async () => { p.getByText(he.loadError.retry).click(); });
  expect(h.asked).toEqual(['races']);
  cleanup();
  h.races = { isLoading: true };
  p = open(true);
  expect([p.queryByText(failed), p.queryByText(noRaces)]).toEqual([null, null]);
  cleanup();
  h.races = { data: { events: [] }, isLoading: false };
  expect(open(true).getByText(noRaces)).toBeTruthy();
});
