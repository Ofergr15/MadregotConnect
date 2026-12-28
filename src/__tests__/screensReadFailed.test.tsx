// @vitest-environment happy-dom
// Server 61 answers 500/503 when a read failed. On these four screens that must not be a skeleton for ever, nor "nothing here":
// the notifications page, the bell's sheet, the profile's data source, the week in the notification composer. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { Suspense, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const INBOX = '/api/notifications/inbox?athleteId=a1';
const ME = '/api/athletes/me?id=a1';
const h = vi.hoisted(() => ({
  byKey: {} as Record<string, { data?: unknown; error?: unknown }>,
  retries: [] as string[],
  tab: '',
  weekStatus: 500,
}));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  apiFetcher: async () => ({}),
  preloadApi: () => {},
  useApi: (k: string | null) => ({
    data: undefined, error: undefined, isLoading: false,
    mutate: async () => { if (k) h.retries.push(k); },
    ...(k ? h.byKey[k] ?? {} : {}),
  }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}), invalidateBearerToken: () => {} }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ auth: {
    getSession: async () => ({ data: { session: null } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
  } }),
}));
const router = { push: () => {}, replace: () => {}, back: () => {} };
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/feed',
  useSearchParams: () => new URLSearchParams(h.tab),
}));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'a1' }));
vi.mock('@/lib/nav-items', async (original) => ({
  ...(await original<typeof import('@/lib/nav-items')>()),
  useNavIdentity: () => ({ effectiveRole: 'runner', isAthlete: true, isOperator: false, accountKnown: true, ready: true, isAcademyOnly: false, isAcademyMember: false }),
}));

const { default: NotificationsPage } = await import('@/app/(app)/dashboard/notifications/page');
const { default: ProfilePage } = await import('@/app/(app)/dashboard/profile/page');
const { Header } = await import('@/components/Header');
const { NotificationCenter } = await import('@/components/NotificationCenter');
const { SurveyVote } = await import('@/components/feed/SurveyVote');
const { default: PostPage } = await import('@/app/(app)/dashboard/content/post/[id]/page');

const failed = { error: Object.assign(new Error('boom'), { status: 500 }) };
const draw = (ui: ReactNode) => render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}>{ui}</NextIntlClientProvider>);
const text = () => document.body.textContent ?? '';

beforeEach(() => {
  h.byKey = {}; h.retries = []; h.tab = ''; h.weekStatus = 500;
  localStorage.setItem('athlete_id', 'a1');
  vi.stubGlobal('fetch', async (url: string) => (url === '/api/dashboard/weekly'
    ? Response.json({ hasPlan: false }, { status: h.weekStatus })
    : Response.json({})));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('the notifications page', () => {
  it('a failed first read: the error and a retry, not the skeleton', () => {
    h.byKey[INBOX] = failed;
    const ui = draw(<NotificationsPage />);
    expect(ui.getByRole('alert').textContent).toContain(he.loadError.title);
    fireEvent.click(ui.getByRole('button', { name: he.loadError.retry }));
    expect(h.retries).toEqual([INBOX]);
  });
  it('a failed refresh keeps the list that is there', () => {
    h.byKey[INBOX] = { ...failed, data: { items: [] } };
    expect(draw(<NotificationsPage />).queryByRole('alert')).toBeNull();
    expect(text()).toContain(he.notifications.emptyYou);
  });
});

describe('the bell', () => {
  const open = async () => {
    const ui = draw(<Header />);
    await waitFor(() => expect(ui.getAllByRole('button', { name: he.header.notifications }).length).toBeGreaterThan(0));
    fireEvent.click(ui.getAllByRole('button', { name: he.header.notifications })[0]);
    return ui;
  };
  it('a failed read is not "nothing new"', async () => {
    h.byKey[INBOX] = failed;
    const ui = await open();
    await waitFor(() => expect(text()).toContain(he.loadError.title));
    expect(text()).not.toContain(he.header.nothingNew);
    fireEvent.click(ui.getByRole('button', { name: he.loadError.retry }));
    expect(h.retries).toEqual([INBOX]);
  });
  it('an empty answer still is', async () => {
    h.byKey[INBOX] = { data: { items: [] } };
    await open();
    await waitFor(() => expect(text()).toContain(he.header.nothingNew));
  });
});

describe('the profile: data source', () => {
  it('a failed read does not say that nothing is connected', async () => {
    h.byKey[ME] = failed; h.tab = 'tab=datasource';
    draw(<ProfilePage />);
    await waitFor(() => expect(text()).toContain(he.profile.connectionUnknown));
    expect(text()).not.toContain(he.profile.noDataSource);
  });
  it('the row on the profile says it could not be checked, not "loading"', async () => {
    h.byKey[ME] = failed;
    const ui = draw(<ProfilePage />);
    fireEvent.click(await ui.findByRole('tab', { name: he.profile.tabSettings }));
    await waitFor(() => expect(text()).toContain(he.profile.connectionUnknown));
  });
  it('read, and nothing is connected: said as before', async () => {
    h.byKey[ME] = { data: { athlete: { hasGarmin: false, hasStrava: false } } }; h.tab = 'tab=datasource';
    draw(<ProfilePage />);
    await waitFor(() => expect(text()).toContain(he.profile.noDataSource));
  });
});

describe('the notification composer: the week', () => {
  const compose = async () => {
    const ui = draw(<NotificationCenter />);
    fireEvent.click((await ui.findAllByRole('button', { name: new RegExp(he.notificationCenter.sendNotification) }))[0]);
    return ui;
  };
  it('a week that was not read is not "no plan", and can be read again', async () => {
    const ui = await compose();
    await waitFor(() => expect(text()).toContain(he.weekSetup.loadFailed));
    expect(text()).not.toContain(he.notificationCenter.noPlan);
    h.weekStatus = 200;
    fireEvent.click(ui.getByRole('button', { name: he.loadError.retry }));
    await waitFor(() => expect(text()).toContain(he.notificationCenter.noPlan));
    expect(text()).not.toContain(he.weekSetup.loadFailed);
  });
});

describe('polls whose answers were not read', () => {
  const polls = (more: object) => vi.stubGlobal('fetch', async (url: string) => Response.json(url === '/api/admin/surveys'
    ? { surveys: [{ id: 's', question_he: 'Synthetic question', options_he: ['x', 'y'], counts: [0, 0], totalResponses: 0, created_at: '2026-12-01T00:00:00Z' }], ...more } : {}));
  it('the notification screen keeps the poll and shows no number', async () => {
    polls({ answersRead: false });
    draw(<NotificationCenter />);
    await waitFor(() => expect(text()).toContain('Synthetic question'));
    expect(text()).not.toContain('0 תשובות');
  });
  it('read: the numbers, as before', async () => {
    polls({});
    draw(<NotificationCenter />);
    await waitFor(() => expect(text()).toContain('0 תשובות'));
  });
  it('a poll on the feed: my answer, and no 0% beside each option', () => {
    const poll = { survey: { options_he: ['x', 'y'], closes_at: null }, myResponse: 1, myResponses: [1] };
    h.byKey['/api/surveys/s?athleteId=a1'] = { data: { ...poll, results: null } };
    draw(<SurveyVote surveyId="s" myAthleteId="a1" />);
    expect(text()).toContain('y ✓');
    expect(text()).not.toContain('0');
    cleanup();
    h.byKey['/api/surveys/s?athleteId=a1'] = { data: { ...poll, results: [{ optionIndex: 1, people: [{ id: 'a1' }] }] } };
    draw(<SurveyVote surveyId="s" myAthleteId="a1" />);
    expect(text()).toContain('100%');
  });
  it('a post: "not read" with a retry, and "no such post" only for that', async () => {
    const key = '/api/admin/content/post?id=p';
    const show = async () => { await act(async () => { draw(<Suspense><PostPage params={Promise.resolve({ id: 'p' })} /></Suspense>); }); };
    h.byKey[key] = failed;
    await show();
    expect(text()).toContain(he.loadError.title);
    cleanup();
    h.byKey[key] = { error: Object.assign(new Error('gone'), { status: 404 }) };
    await show();
    expect(text()).toContain(he.postResults.notFound);
  });
});
