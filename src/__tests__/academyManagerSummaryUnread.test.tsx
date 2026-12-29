// @vitest-environment happy-dom
// The manager's summary says so when it did not load, and can be tried again. It showed a dash and nothing else.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const SUMMARY = '/api/academy/summary'; const HOME = '/api/academy/home'; const BOARD = '/api/academy/coach-today';
const h = vi.hoisted(() => ({ failing: [] as string[], loading: false, asked: [] as string[], missing: undefined as string[] | undefined, trainees: [] as object[] }));
const DATA: Record<string, object> = {
  [SUMMARY]: { trainees: 12, coaches: 3, unpaired: 0, inFunnel: 0, registrationOpen: false },
  [HOME]: { weeks: [], month: { joined: 0, left: 0 }, approvals: [], funnel: null },
  [BOARD]: { trainees: [] },
};
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string) => {
    const failed = h.failing.includes(key);
    return {
      data: failed || h.loading ? undefined : { ...DATA[key], ...(key === BOARD ? { missing: h.missing, trainees: h.trainees } : {}) },
      error: failed ? new Error('500') : undefined, mutate: async () => { h.asked.push(key); },
    };
  },
}));
import { AcademyManagerSummary } from '@/components/management/AcademyManagerSummary';

beforeEach(() => { h.failing = []; h.loading = false; h.asked = []; h.missing = undefined; h.trainees = []; });
afterEach(cleanup);
const open = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyManagerSummary /></NextIntlClientProvider>);
const doors = (c: HTMLElement) => c.querySelectorAll('a[href^="/dashboard/academy"]').length;

it('nothing loaded: the failure and a retry in place of the numbers, and the doors stay', async () => {
  h.failing = [SUMMARY, HOME, BOARD];
  const { getByText, queryByText, container } = open();
  expect(getByText(he.loadError.title)).toBeTruthy();
  expect(queryByText('–')).toBeNull();
  expect(doors(container)).toBeGreaterThan(0);
  await act(async () => { getByText(he.loadError.retry).click(); });
  expect([...h.asked].sort()).toEqual([SUMMARY, HOME, BOARD].sort());
});

it.each([SUMMARY, HOME, BOARD])('%s did not load: said, and the rest is shown', async (path) => {
  h.failing = [path];
  const { getByText, queryByText } = open();
  expect(getByText(he.loadError.partial)).toBeTruthy();
  expect(!!queryByText('12')).toBe(path !== SUMMARY);
  await act(async () => { getByText(he.loadError.retry).click(); });
  expect(h.asked).toContain(path);
});

it('a board that names a missing part is said too', () => {
  h.missing = ['notes'];
  expect(open().getByText(he.loadError.partial)).toBeTruthy();
});

it('read, or still on its way: nothing is said', () => {
  expect(open().queryByText(he.loadError.partial)).toBeNull();
  cleanup(); h.loading = true;
  const { queryByText } = open();
  expect([queryByText(he.loadError.partial), queryByText(he.loadError.title)]).toEqual([null, null]);
});

it('the km of whoever\'s plan was not read are in neither side of the percent', () => {
  const one = (athleteId: string, done: number, planned: number, more: object = {}) => ({ athleteId, name: athleteId, weekKm: { done, planned }, reasons: [], ...more });
  h.trainees = [one('a', 20, 40), one('b', 30, 0, { planNotRead: true })];
  const { getByText, queryByText } = open();
  expect(getByText('50%')).toBeTruthy(); // it was 125%
  expect(queryByText('125%')).toBeNull();
  cleanup(); h.trainees = [one('b', 30, 0, { planNotRead: true })];
  expect(open().queryByText(/%$/)).toBeNull();
});
