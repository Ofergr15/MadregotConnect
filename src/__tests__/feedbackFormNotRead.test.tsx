// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';

/** The web's "how was it" form when the saved answer was not read: no form, since saving an empty one replaces the answer. */

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/feedback', useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams('activity=777') }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/FeedbackThread', () => ({ FeedbackThread: () => null }));
vi.mock('@/components/activity/ExecutionQuality', () => ({ ExecutionQuality: () => null }));
vi.mock('@/components/activity/execution-context', () => ({ useExecutionVerdict: () => ({ verdict: null, loading: false }) }));
const { default: Page } = await import('@/app/(app)/dashboard/feedback/page');

let down = true;
beforeEach(() => {
  down = true;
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
