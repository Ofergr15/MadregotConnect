// @vitest-environment happy-dom
// Two answers the web kept to itself: a run whose host said no, and a message that reached the feed but not the circle.
// Synthetic people only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => {
  const person = { id: 'a2', name: 'Synthetic Runner', avatarUrl: null, pack: 1 };
  return {
    answers: {} as Record<string, number | { status: string } | Promise<number>>,
    headers: true,
    sent: [] as Array<{ url: string; body: Record<string, unknown> }>,
    run: { messages: [], meetup: {
      id: 'm1', host: person, date: '2026-12-26', startTime: '06:00', location: 'Park', lat: null, lng: null, kind: null, plannedPace: null, distanceKm: 10,
      notes: null, audience: 'club', pack: 1, going: [person], isHost: false, joined: false, messageCount: 0, status: 'open', over: false,
    } },
  };
});
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: key === '/api/runs/meetups/m1' ? h.run : undefined, mutate: async () => undefined }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => { if (!h.headers) throw new Error('no session'); return {}; } }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false }));
vi.mock('@/components/content/use-hub', () => ({ useContentLevels: () => ({ levels: null }) }));
vi.mock('@/components/FeedCard', () => ({ FeedCard: () => <article /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
import RunPage from '@/app/(app)/dashboard/run-together/[id]/page';
import { HOUR_PASSED, HOUR_PASSED_UNSURE } from '@/lib/publish/passed-hour';
import { localField } from '@/lib/publish/returned';
import PublishPage from '@/app/(app)/dashboard/content/publish/page';

beforeEach(() => {
  h.sent = [];
  h.headers = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'POST') throw new TypeError('not read'); // what was sent is looked for after a lost answer
    h.sent.push({ url, body: JSON.parse(init?.body ?? '{}') });
    const a = await (h.answers[url] ?? 200);
    if (a === 0) throw new TypeError('offline');
    return typeof a === 'number' ? new Response(a === 500 ? '{"error":"Failed to publish"}' : '{}', { status: a }) : new Response(JSON.stringify(a));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (node: React.ReactElement) => act(async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
});
const press = async (text: string) => {
  const find = () => Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === text);
  await vi.waitFor(() => expect(find(), text).toBeTruthy());
  await act(async () => { fireEvent.click(find()!); });
};

describe('joining a run', () => {
  it.each(['declined', 'accepted'])('the server answers %s', async (status) => {
    h.answers = { '/api/runs/meetups/requests': { status } };
    await show(<RunPage params={Promise.resolve({ id: 'm1' })} />);
    await press('אצטרף');
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    await vi.waitFor(() => expect(document.body.textContent?.includes(he.runTogether.notApproved)).toBe(status === 'declined'));
  });
});

describe('a message to the feed and the circle', () => {
  const FEED = '/api/admin/publish/message', CIRCLE = '/api/admin/club-stories', w = he.publish;
  const said = () => document.querySelector('p[role="status"]')?.textContent;
  const publish = async (feed: number, circle: number) => {
    h.answers = { [FEED]: feed, [CIRCLE]: circle };
    await show(<PublishPage />);
    await act(async () => { fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Synthetic message' } }); });
    await press(w.placeBoth);
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBeTruthy());
  };

  it('a second tap while the circle is asked sends nothing', async () => {
    let answer: (status: number) => void = () => {};
    h.answers = { [CIRCLE]: new Promise<number>((r) => { answer = r; }) };
    await show(<PublishPage />);
    await act(async () => { fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Synthetic message' } }); });
    await press(w.placeBoth);
    const button = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === w.cta_message)!;
    await act(async () => { fireEvent.click(button); });
    expect(button.disabled).toBe(true);
    await act(async () => { fireEvent.click(button); });
    await act(async () => { answer(200); });
    await vi.waitFor(() => expect(said()).toBe(w.published));
    expect(h.sent.map((x) => x.url)).toEqual([CIRCLE, FEED]);
  });
  it('no session: said, nothing sent, and the button is back', async () => {
    h.headers = false;
    await publish(200, 200);
    expect(said()).toBe(w.failed);
    expect(h.sent).toEqual([]);
    await press(w.cta_message);
  });
  it('the circle refused: said, and the retry goes to the circle only, with no push', async () => {
    await publish(200, 500);
    expect(said()).toBe(`${w.circleMissed} ${w.circleRetry}`);
    h.answers = {};
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBe(w.published));
    expect(h.sent.map((x) => x.url)).toEqual([CIRCLE, FEED, CIRCLE]);
    expect(h.sent[2].body.push).toBe(false);
  });
  it('the feed failed: said, and the retry goes to the feed only', async () => {
    await publish(500, 200);
    expect(said()).toBe(`${w.circleUp} ${w.feedMissed} ${w.feedRetry}`);
    h.answers = {};
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBe(w.published));
    expect(h.sent.map((x) => x.url)).toEqual([CIRCLE, FEED, FEED]);
  });
  it.each([
    ['not allowed in the circle: no retry is offered', 200, 403, w.circleMissed],
    ['no answer about the circle', 200, 0, w.circleUnclear],
    ['both went up', 200, 200, w.published],
    ['the circle is up, no answer about the feed: never "failed"', 0, 200, `${w.circleUp} ${w.feedUnclear}`],
    ['the circle is up, not allowed in the feed: no retry is offered', 403, 200, `${w.circleUp} ${w.feedMissed}`],
    ['the feed failed, no answer about the circle', 500, 0, `${w.feedMissed} ${w.circleNotKnown}`],
    ['both failed', 500, 500, w.failed],
    ['no answer about both', 0, 0, w.noAnswer],
  ])('%s', async (_name, feed, circle, words) => {
    await publish(feed, circle);
    expect(said()).toBe(words);
  });

  const later = async (ms: number, place: 'feed' | 'both') => {
    await show(<PublishPage />);
    await act(async () => { fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Synthetic message' } }); });
    if (place === 'both') await press(w.placeBoth);
    await press(w.later);
    await act(async () => { fireEvent.change(document.querySelector('input[type="datetime-local"]')!, { target: { value: localField(ms) } }); });
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBeTruthy());
  };
  it.each(['feed', 'both'] as const)('an hour that has passed (%s): said, and nothing is sent, not to the circle either', async (place) => {
    await later(Date.now() - 3_600_000, place);
    expect(said()).toBe(HOUR_PASSED.error);
    expect(h.sent).toEqual([]);
  });
  it('a try with no answer, tapped again once the hour is too close: the server is asked, and its words are said', async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    h.answers = { [FEED]: 0 };
    await later(now + 3_600_000, 'feed');
    expect(said()).toBe(w.noAnswer);
    now += 3_600_000;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: HOUR_PASSED.code, error: 'not clear if it waits' }, { status: 409 })));
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBe('not clear if it waits'));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ scheduled: true, sent: 0 })));
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBe(w.published));
    clock.mockRestore();
  });
  it('feed and circle, no answer about both, and the hour is too close by the second tap: not "nothing was sent"', async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    h.answers = { [FEED]: 0, [CIRCLE]: 0 };
    await later(now + 3_600_000, 'both');
    expect(said()).toBe(w.noAnswer);
    const before = h.sent.length;
    now += 3_600_000;
    await press(w.cta_message);
    await vi.waitFor(() => expect(said()).toBe(HOUR_PASSED_UNSURE.error));
    expect(h.sent).toHaveLength(before);
    clock.mockRestore();
  });
  it('the server says it passed: its reason, with what is up already', async () => {
    h.answers = { [CIRCLE]: 200 };
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (url === FEED ? Promise.resolve(Response.json({ ...HOUR_PASSED }, { status: 409 })) : plain(url, init))));
    await later(Date.now() + 3_600_000, 'both');
    expect(said()).toBe(`${w.circleUp} ${w.feedMissed} ${HOUR_PASSED.error}`);
  });
});
