// @vitest-environment happy-dom
/**
 * R22 G2 follow-up (tickets 162/161) — /dashboard/academy: the screen's own reads start
 * beside /api/auth/me, not after it.
 *
 * The page picks its lens (manager / coach / trainee) from /api/auth/me, and only then
 * mounted the component that asked for the academy data: a waterfall on every open. Now
 * the keys this identity asked on this screen last time (lib/screen-keys) go out at once,
 * into the SWR cache only. Pinned here: the read starts while /api/auth/me is still
 * pending; nothing but the skeleton renders until it answers; the lens the answer picks is
 * the only one that mounts (a trainee never mounts the staff shell, whatever was warmed);
 * and no warming in a preview or while viewing as somebody. Role gating stays on the
 * server: every warmed GET is the caller's own, through the same prefetchApi. Synthetic
 * data only.
 */
import { act, cleanup, render as rtlRender } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const ME = 'a1a1a1a1-1111-4111-8111-111111111111';
const MEMBERS_KEY = '/api/academy/members?weekStart=2030-01-06';
const HOME_KEY = '/api/academy/home';

const h = vi.hoisted(() => ({
  me: { isLoading: true } as { data?: unknown; isLoading?: boolean; error?: unknown },
  prefetched: [] as string[],
  viewMode: null as string | null,
  viewing: false,
}));

vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => {
    if (k === '/api/auth/me') { return { mutate: async () => undefined, ...h.me }; }
    return { mutate: async () => undefined, data: undefined, isLoading: false };
  },
  prefetchApi: (k: string) => { h.prefetched.push(k); return Promise.resolve({ synthetic: true }); },
  apiHeaders: async () => ({}),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/academy',
}));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: { user: { email: 'trainee@madregot.test' } } } }) } }),
}));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), getViewMode: () => h.viewMode }));
vi.mock('@/lib/view-as-person', async (orig) => ({
  ...(await orig<object>()),
  isViewingPerson: () => h.viewing,
  getViewedPerson: () => (h.viewing ? { id: 'v-1', name: 'Viewed' } : null),
}));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => ME }));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => false }));
vi.mock('@/components/WidePage', () => ({ WidePage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/academy/AcademyShell', () => ({ AcademyShell: () => <div data-testid="staff-shell" /> }));
vi.mock('@/components/academy/AcademyMyView', () => ({ AcademyMyView: () => <div data-testid="trainee-view" /> }));
vi.mock('@/components/trainee/TraineeBoard', () => ({ TraineeBoard: () => <div data-testid="trainee-board" /> }));

// What this identity's academy screen asked last time (the shape lib/screen-keys keeps).
beforeAll(() => {
  localStorage.setItem('athlete_id', ME);
  localStorage.setItem('athlete_email', 'trainee@madregot.test');
  const now = Date.now();
  localStorage.setItem('mc_screen_keys_v1', JSON.stringify({
    id: ME, s: { '/dashboard/academy': { n: 3, k: { [MEMBERS_KEY]: now - 1000, [HOME_KEY]: now - 2000 } } },
  }));
});

// A fresh module graph per test: ScreenPrefetch skips a key warmed in the last 10 s, so a
// shared one would make every test after the first pass without warming anything.
let Page: typeof import('@/app/(app)/dashboard/academy/page').default;
let IntlProvider: typeof import('next-intl').NextIntlClientProvider;
beforeEach(async () => {
  h.me = { isLoading: true }; h.prefetched = []; h.viewMode = null; h.viewing = false;
  vi.resetModules();
  Page = (await import('@/app/(app)/dashboard/academy/page')).default;
  IntlProvider = (await import('next-intl')).NextIntlClientProvider;
});
afterEach(() => { cleanup(); });

const render = () =>
  rtlRender(<IntlProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></IntlProvider>);

describe('academy: its own reads beside /api/auth/me', () => {
  it('the learned reads go out while /api/auth/me is still pending, and only the skeleton renders', async () => {
    const { queryByTestId, container } = render();
    await act(async () => {});
    expect(h.prefetched).toEqual([MEMBERS_KEY, HOME_KEY]);
    expect(h.me.data).toBeUndefined();                       // auth/me has not answered
    expect(queryByTestId('staff-shell')).toBeNull();
    expect(queryByTestId('trainee-view')).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('when /api/auth/me answers "runner", only the trainee view mounts, never the staff shell', async () => {
    h.me = { data: { role: 'runner', roles: ['runner'], isAcademy: true }, isLoading: false };
    const { queryByTestId } = render();
    await act(async () => {});
    expect(queryByTestId('trainee-view')).not.toBeNull();
    expect(queryByTestId('staff-shell')).toBeNull();
  });

  it('when /api/auth/me fails, the error card shows and no lens mounts', async () => {
    h.me = { error: Object.assign(new Error('down'), { status: 500 }), isLoading: false };
    const { queryByTestId, getByRole } = render();
    await act(async () => {});
    expect(getByRole('alert')).toBeTruthy();
    expect(queryByTestId('staff-shell')).toBeNull();
    expect(queryByTestId('trainee-view')).toBeNull();
  });

  it('a preview (the token is the admin\'s, the lens is not) warms nothing', async () => {
    h.viewMode = 'runner';
    render();
    await act(async () => {});
    expect(h.prefetched).toEqual([]);
  });

  it('viewing the app as somebody warms nothing', async () => {
    h.viewing = true;
    render();
    await act(async () => {});
    expect(h.prefetched).toEqual([]);
  });
});
