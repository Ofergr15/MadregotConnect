// @vitest-environment happy-dom
// The coach's activities screen: a week that was not read is said, with a way to try again. It was dashes, "0 runs" and an
// empty list. The real page over a fetch the test answers by hand. Made-up names only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ asked: [] as Array<{ since: string; answer: (r: Response | Error) => void }> }));
vi.mock('@/lib/activities-client', () => ({
  fetchActivities: ({ since }: { since: string }) => new Promise<Response>((ok, no) => { h.asked.push({ since, answer: (r) => (r instanceof Error ? no(r) : ok(r)) }); }),
}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: undefined, isLoading: false }) }));
vi.mock('@/lib/week-choice-client', () => ({ useWeekPlan: () => false }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}), invalidateBearerToken: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/ActivityFeed', () => ({ ActivityFeed: ({ activities }: { activities: Array<{ id: string }> }) => <div data-testid="feed">{activities.map((a) => a.id).join()}</div> }));
vi.mock('@/components/ManualActivitySheet', () => ({ ManualActivitySheet: () => null }));
vi.mock('@/components/profile/ProfileActivityFeed', () => ({ ProfileActivityFeed: () => null }));
import ActivitiesPage from '@/app/(app)/dashboard/activities/page';

const runs = (id: string, week: string) => new Response(JSON.stringify({ activities: [{ id, athlete_id: 'x', start_time: `${week}T07:00:00+00:00`, distance: 10_000, duration: 3000 }] }));
const failed = he.loadError.title, retry = he.loadError.retry;
const answer = (i: number, r: Response | Error) => act(async () => { h.asked[i].answer(r); });
const open = async () => {
  const p = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ActivitiesPage /></NextIntlClientProvider>);
  await act(async () => {});
  return p;
};
beforeEach(() => { h.asked = []; localStorage.clear(); localStorage.setItem('coach_email', 'coach@example.com'); });
afterEach(cleanup);

it.each<[string, () => Response | Error]>([
  ['the server failed', () => new Response('{}', { status: 500 })],
  ['no connection', () => new TypeError('Failed to fetch')],
  ['an answer without its list', () => new Response('{}')],
])('%s: said, no zeros, and trying again shows the week', async (_, bad) => {
  const p = await open();
  await answer(0, bad());
  expect(p.getByText(failed)).toBeTruthy();
  expect(p.queryByTestId('feed')).toBeNull();
  fireEvent.click(p.getByText(retry));
  await answer(1, runs('r1', h.asked[1].since));
  expect(p.getByTestId('feed').textContent).toBe('r1');
  expect(p.queryByText(failed)).toBeNull();
});

it('a week with no runs is shown as before', async () => {
  const p = await open();
  await answer(0, new Response('{"activities":[]}'));
  expect(p.getByTestId('feed').textContent).toBe('');
  expect(p.queryByText(failed)).toBeNull();
});

it('another week that was not read is said', async () => {
  const p = await open();
  await answer(0, runs('now', h.asked[0].since));
  fireEvent.click(p.getByLabelText(he.activities.previousWeek));
  await act(async () => {});
  await answer(1, new Response('{}', { status: 500 }));
  expect(p.getByText(failed)).toBeTruthy();
});

it('a late answer for the week that was left does not empty the week on the screen', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"synced":0}')));
  localStorage.setItem('athlete_id', 'me');
  const p = await open();
  const week = h.asked[0].since;
  await answer(0, runs('now', week));
  fireEvent.click(p.getByText(he.activities.sync));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(h.asked).toHaveLength(2); // the sync reads the week again
  fireEvent.click(p.getByLabelText(he.activities.previousWeek));
  await act(async () => {});
  await answer(2, runs('old', h.asked[2].since));
  await answer(1, runs('now', week));
  expect(p.getByTestId('feed').textContent).toBe('old');
  vi.unstubAllGlobals();
});
