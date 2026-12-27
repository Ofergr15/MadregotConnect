// @vitest-environment happy-dom
// The website's search says so when the search failed, and can be tried again. It said "no results", or kept the names of
// the text before. The real page and the real useApi over a fetch the test answers by hand. Made-up names only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { SWRConfig } from 'swr';
import he from '../../messages/he.json';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ Authorization: 'Bearer t' }), invalidateBearerToken: () => {} }));
vi.mock('@/lib/sentry/report-client-fetch', () => ({ reportClientFetchError: () => {} }));
vi.mock('@/lib/nav-items', async (orig) => ({ ...(await orig<object>()), useNavItems: () => ({ navItems: [] }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/search',
}));
import SearchPage from '@/app/(app)/dashboard/search/page';
import { SWR_DEFAULTS } from '@/lib/api';

const EMPTY = { members: [], events: [], products: [], perks: [], albums: [], runs: { today: [], runs: [] } };
const found = (name: string) => ({ ...EMPTY, members: [{ id: `id-${name}`, name, avatarUrl: null }] });
const START = { pack: [], packName: null, races: [], albums: [], today: '2026-12-25' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type Answer = () => Response | Promise<Response>;
/** By typed text; 'start' is the screen before typing. */
let answers: Record<string, Answer>;
const failed = he.loadError.title, retry = he.loadError.retry, none = he.search.noResults;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  answers = { start: () => json(START) };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = new URL(url, 'http://x');
    if (u.pathname !== '/api/search') return json({});
    return answers[u.searchParams.get('start') ? 'start' : u.searchParams.get('q') ?? '']();
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const settle = (ms = 400) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async () => {
  const page = render(
    <SWRConfig value={{ ...SWR_DEFAULTS, provider: () => new Map(), errorRetryCount: 0 }}>
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><SearchPage /></NextIntlClientProvider>
    </SWRConfig>,
  );
  await settle();
  const box = page.container.querySelector('input')!;
  return { ...page, box, type: async (value: string) => { fireEvent.change(box, { target: { value } }); await settle(); } };
};

it.each<[string, Answer]>([
  ['the server failed', () => json({ error: 'Search failed' }, 500)],
  ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['not JSON', () => new Response('<html>')],
  ['an answer without its lists', () => json({ error: 'x' })],
  ['an empty answer', () => json(null)],
])('%s: said, what was typed stays, and trying again reads it', async (_, bad) => {
  answers.noga = bad;
  const p = await open();
  await p.type('noga');
  expect(p.getByText(failed)).toBeTruthy();
  expect(p.queryByText(none)).toBeNull();
  expect(p.box.value).toBe('noga');
  answers.noga = () => json(found('Noga Demo'));
  fireEvent.click(p.getByText(retry));
  await settle();
  expect(p.getByText('Noga Demo')).toBeTruthy();
  expect([p.queryByText(failed), p.box.value]).toEqual([null, 'noga']);
});

it('read, and nobody answers: "no results", as before', async () => {
  answers.noga = () => json(EMPTY);
  const p = await open();
  await p.type('noga');
  expect(p.getByText(none)).toBeTruthy();
  expect(p.queryByText(failed)).toBeNull();
});

it('a failure does not show the names of the text before', async () => {
  answers.noga = () => json(found('Noga Demo'));
  answers.shira = () => json({}, 500);
  const p = await open();
  await p.type('noga');
  expect(p.getByText('Noga Demo')).toBeTruthy();
  await p.type('shira');
  expect(p.getByText(failed)).toBeTruthy();
  expect(p.queryByText('Noga Demo')).toBeNull();
});

it.each<[string, () => Response]>([['an answer', () => json(found('Noga Demo'))], ['a failure', () => json({}, 500)]])('%s to the text before that comes late changes nothing', async (_, late) => {
  let arrive!: (r: Response) => void;
  answers.noga = () => new Promise<Response>((r) => { arrive = r; });
  answers.shira = () => json(found('Shira Demo'));
  const p = await open();
  await p.type('noga');
  await p.type('shira');
  expect(p.getByText('Shira Demo')).toBeTruthy();
  await act(async () => { arrive(late()); });
  await settle();
  expect(p.getByText('Shira Demo')).toBeTruthy();
  expect([p.queryByText('Noga Demo'), p.queryByText(failed)]).toEqual([null, null]);
});

it('the screen before typing: said, and trying again opens it', async () => {
  answers.start = () => json({}, 500);
  const p = await open();
  expect(p.getByText(failed)).toBeTruthy();
  answers.start = () => json(START);
  fireEvent.click(p.getByText(retry));
  await settle();
  expect(p.queryByText(failed)).toBeNull();
  expect(p.getByText(he.search.shortcutRecords)).toBeTruthy();
});
