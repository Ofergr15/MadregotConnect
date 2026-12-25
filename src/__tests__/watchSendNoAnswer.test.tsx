// @vitest-environment happy-dom
// A send to a watch, or a notification, that got no answer is not called failed. A route's own 502 still is. Synthetic people only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({
  answer: { status: 0, body: '' }, posts: 0,
  watch: { garminConnected: true, weekStartDate: '2026-12-20', hasPlan: true, onWatch: [] as string[], days: {} },
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: key === '/api/my-watch' ? h.watch : undefined, mutate: async () => undefined }),
}));
import { gotNoAnswer } from '@/lib/no-answer';
import { WatchStatus } from '@/components/WatchStatus';
import { ResendButton } from '@/components/academy/PlansWeekStatus';

beforeEach(() => {
  h.posts = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {
    h.posts += 1;
    if (h.answer.status === 0) throw new TypeError('offline');
    return new Response(h.answer.body, { status: h.answer.status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const DOUBT = he.publish.noAnswer;
const text = () => document.body.textContent ?? '';
const press = async (node: React.ReactElement) => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
  await act(async () => { fireEvent.click(document.querySelector('button')!); });
  await vi.waitFor(() => expect(h.posts).toBe(1));
};

describe.each([
  ['nothing came back', { status: 0, body: '' }, true],
  ['a gateway gave up', { status: 504, body: '<html>' }, true],
  ['a gateway answered for the server', { status: 502, body: '<html>' }, true],
  ['a gateway answered in JSON', { status: 504, body: '{"error":{"code":"504","message":"timeout"}}' }, true],
  ['the server refused with its own 502', { status: 502, body: '{"error":"push-failed"}' }, false],
  ['the server failed', { status: 500, body: '{"error":"x"}' }, false],
])('%s', (_name, answer, unclear) => {
  beforeEach(() => { h.answer = answer; });
  const said = (failed: string) => vi.waitFor(() => {
    expect(text().includes(DOUBT)).toBe(unclear);
    expect(text().includes(failed)).toBe(!unclear);
  });
  it('the runner sends to their own watch', async () => { await press(<WatchStatus date="2026-12-24" />); await said(he.watchStatus.failed); });
  it('a trainee’s week is sent again', async () => { await press(<ResendButton athleteId="a1" weekStart="2026-12-20" />); await said('השליחה נכשלה'); });
});

it('a 200 whose body never arrived is not an answer; one that did is', () => {
  expect(gotNoAnswer({ ok: true, status: 200 }, null)).toBe(true);
  expect(gotNoAnswer({ ok: true, status: 200 }, {})).toBe(false);
});
