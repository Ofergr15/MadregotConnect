// @vitest-environment happy-dom
// "Run together" on the website when the answer did not come: the two pages span for good. Synthetic people only.
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as unknown, asked: 0, went: '' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (to: string) => { h.went = to; } }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/run-together/MeetupsMap', () => ({ MeetupsMap: () => null }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: () => ({ data: h.data, error: h.error, isLoading: false, mutate: async () => { h.asked += 1; } }),
}));
import RunPage from '@/app/(app)/dashboard/run-together/[id]/page';
import BoardPage from '@/app/(app)/dashboard/run-together/page';

const params = Promise.resolve({ id: 'm1' });
const show = async (page: React.ReactNode) => {
  const out = render(<div />);
  await act(async () => { out.rerender(<NextIntlClientProvider locale="he" messages={he}><Suspense>{page}</Suspense></NextIntlClientProvider>); });
  return out;
};
const failed = (status: number) => { h.error = Object.assign(new Error(`Request failed: ${status}`), { status }); };
const person = { id: 'a2', name: 'Synthetic Runner', avatarUrl: null, pack: 1 };
const meetup = {
  id: 'm1', host: person, date: '2026-12-29', startTime: '18:30', location: 'Park', lat: null, lng: null, kind: null, plannedPace: null, distanceKm: 10,
  notes: null, pack: 1, going: [person], isHost: false, joined: true, messageCount: 0, status: 'open', over: false,
};

beforeEach(() => { h.data = undefined; h.error = undefined; h.asked = 0; h.went = ''; });
afterEach(cleanup);

describe('messages that could not be read', () => {
  it('are said, with a retry, in place of "write the first one"', async () => {
    h.data = { meetup, messages: [], messagesUnread: true };
    const { container, getByText } = await show(<RunPage params={params} />);
    expect(container.textContent).toContain(he.runTogether.messagesUnread);
    expect(container.textContent).not.toContain(he.runTogether.messagesFirst);
    fireEvent.click(getByText(he.loadError.retry));
    expect(h.asked).toBe(1);
  });
  it('an empty chat still invites to write', async () => {
    h.data = { meetup, messages: [] };
    const { container } = await show(<RunPage params={params} />);
    expect(container.textContent).toContain(he.runTogether.messagesFirst);
  });
});

describe('a page whose answer did not come', () => {
  it.each([['the board', () => <BoardPage />], ['a run', () => <RunPage params={params} />]])('%s says so and asks again; before the answer it only waits', async (_n, page) => {
    expect((await show(page())).container.textContent).not.toContain(he.loadError.title);
    cleanup();
    failed(500);
    const { container, getByText } = await show(page());
    expect(container.textContent).toContain(he.loadError.title);
    fireEvent.click(getByText(he.loadError.retry));
    expect(h.asked).toBe(1);
  });
  it('a run that is not there says that, and leads to all the runs', async () => {
    failed(404);
    const { getByText } = await show(<RunPage params={params} />);
    expect(getByText(he.runTogether.runNotFound)).toBeTruthy();
    fireEvent.click(getByText(he.runTogether.allRuns));
    expect(h.went).toBe('/dashboard/run-together');
  });
  it('a failed refresh keeps the run on screen', async () => {
    h.data = { meetup, messages: [] }; failed(500);
    expect((await show(<RunPage params={params} />)).container.textContent).toContain('Park');
  });
});
