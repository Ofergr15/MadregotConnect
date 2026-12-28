// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** "How was it": thanks and home only after the save. A save that failed keeps every word; a double tap saves once (a pain report reaches people). */
const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/feedback', useRouter: () => router, useSearchParams: () => new URLSearchParams('activity=777') }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/FeedbackThread', () => ({ FeedbackThread: () => null }));
vi.mock('@/components/PushOptIn', () => ({ requestPushOptInPrompt: () => {} }));
vi.mock('@/components/activity/ExecutionQuality', () => ({ ExecutionQuality: () => null }));
vi.mock('@/components/activity/execution-context', () => ({ useExecutionVerdict: () => ({ verdict: null, loading: false }) }));
const { default: Page } = await import('@/app/(app)/dashboard/feedback/page');

const w = he.workoutFeedback;
let answers: Array<(r: Response) => void> = [];
const sent = () => vi.mocked(fetch).mock.calls.filter(([, i]) => i?.method === 'POST');
const answer = (status: number) => act(async () => { answers.shift()!(new Response('{}', { status })); await vi.advanceTimersByTimeAsync(0); });
const submit = () => screen.getByRole('button', { name: w.submit });
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  vi.useFakeTimers();
  answers = []; router.push.mockClear();
  localStorage.setItem('athlete_id', 'me');
  vi.stubGlobal('fetch', vi.fn((_u: string, i?: RequestInit) => (i?.method === 'POST'
    ? new Promise<Response>((r) => { answers.push(r); })
    : Promise.resolve(new Response(JSON.stringify({ activity: null, watchRpe: null, watchFeel: null, existing: null }))))));
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await settle();
  fireEvent.click(screen.getByRole('button', { name: w.yes }));
  fireEvent.change(screen.getByPlaceholderText(w.painDetail), { target: { value: 'left knee' } });
  fireEvent.click(screen.getByRole('button', { name: new RegExp(w.addNote) }));
  fireEvent.change(screen.getByPlaceholderText(w.commentPlaceholder), { target: { value: 'my words' } });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('a slow save: no thanks and no leaving before the answer, then both', async () => {
  fireEvent.click(submit());
  await settle(10_000);
  expect(screen.queryByText(w.thanks)).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  await answer(200);
  expect(screen.getByText(w.thanks)).toBeTruthy();
  await settle(1500);
  expect(router.push.mock.calls).toEqual([['/dashboard']]);
});

it('a late failure: said, every word is still there, and trying again sends the same report', async () => {
  fireEvent.click(submit());
  await settle(5000);
  await answer(500);
  expect(screen.getByRole('alert').textContent).toBe(w.submitError);
  expect(screen.getByPlaceholderText<HTMLInputElement>(w.painDetail).value).toBe('left knee');
  expect(screen.getByPlaceholderText<HTMLTextAreaElement>(w.commentPlaceholder).value).toBe('my words');
  await settle(5000);
  expect(router.push).not.toHaveBeenCalled();
  fireEvent.click(submit());
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  await answer(200);
  expect(sent()).toHaveLength(2);
  expect(sent()[1][1]!.body).toBe(sent()[0][1]!.body);
  expect(JSON.parse(String(sent()[1][1]!.body))).toMatchObject({ activityId: '777', pain: true, painDetail: 'left knee', comment: 'my words' });
});

it('two taps in one moment send one report', async () => {
  const b = submit();
  act(() => { b.click(); b.click(); });
  await settle();
  fireEvent.click(b);
  await settle();
  expect(sent()).toHaveLength(1);
});

it('gone elsewhere before the thanks ended: not pulled back home', async () => {
  fireEvent.click(submit());
  await settle();
  await answer(200);
  cleanup();
  await settle(3000);
  expect(router.push).not.toHaveBeenCalled();
});
