// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';

/** The web's "how was it" form when the saved answer was not read: no form, since saving an empty one replaces the answer. */

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/feedback', useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams(link) }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/FeedbackThread', () => ({ FeedbackThread: () => null }));
vi.mock('@/components/activity/ExecutionQuality', () => ({ ExecutionQuality: () => null }));
vi.mock('@/components/activity/execution-context', () => ({ useExecutionVerdict: () => ({ verdict: null, loading: false }) }));
const { default: Page } = await import('@/app/(app)/dashboard/feedback/page');

let down = true;
let link = '';
beforeEach(() => {
  down = true;
  link = 'activity=777';
  localStorage.setItem('athlete_id', 'me');
  vi.stubGlobal('fetch', vi.fn(async () => (down
    ? new Response('{"error":"Internal error"}', { status: 500 })
    : new Response(JSON.stringify({ activity: { id: 'run', activity_name: 'Easy', distance: 10000 }, watchRpe: null, watchFeel: null, existing: { id: 'f', difficulty: 6, comment: 'my words' } }), { status: 200 }))));
});
afterEach(() => { cleanup(); localStorage.clear(); });

it('says it did not load, and a tap brings the form with the saved answer', async () => {
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  const retry = await screen.findByRole('button', { name: en.loadError.retry });
  expect(screen.queryByText(en.workoutFeedback.title)).toBeNull();
  down = false;
  fireEvent.click(retry);
  expect(await screen.findByText(en.workoutFeedback.title)).toBeTruthy();
  expect(screen.getByRole('button', { name: /^6 · / }).getAttribute('aria-pressed')).toBe('true');
});

/** The number of a Strava run changes when Garmin completes it; the id of our own row does not. */
it.each([
  ['with our own id', 'activity=-555&run=aaaaaaaa-aaaa-4aaa-8aaa-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'],
  ['an older one, with the number only', 'activity=-555', '-555'],
  ['with something else for an id', 'activity=-555&run=null', '-555'],
])('a link %s: read and saved by it', async (_n, query, name) => {
  link = query;
  down = false;
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: en.workoutFeedback.submit }));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls).toHaveLength(2));
  const [[read], [, sent]] = vi.mocked(fetch).mock.calls;
  expect(String(read)).toContain(`&activityId=${name}`);
  expect(JSON.parse(String(sent?.body))).toMatchObject({ activityId: name, difficulty: 6 });
});
