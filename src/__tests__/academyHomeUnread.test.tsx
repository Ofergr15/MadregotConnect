// @vitest-environment happy-dom
// The academy home says so when its cards, the coach tools, the readiness, the messages or the watch report did not load,
// and can be tried again.
// It looked like a quiet day. The real shell; its sheets and the home's own cards are left out. Synthetic data only.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ failing: '', loading: '', asked: [] as string[], readiness: undefined as unknown }));
const MEMBERS = {
  members: [], coaches: [], bands: [], scope: 'coach', pending: { registrations: 0, results: 0 },
  team: { members: 0, approved: 0, activeThisWeek: 0, weekKm: 0, completionRate: null },
};
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null) => {
    const path = (key ?? '').split('?')[0];
    const mutate = async () => { h.asked.push(path); };
    if (path === '/api/academy/members') return { data: MEMBERS, isLoading: false, mutate };
    if (path === '/api/academy/readiness' && h.readiness) return { data: h.readiness, isLoading: false, mutate };
    return { data: undefined, isLoading: path === h.loading, error: path && path === h.failing ? new Error('500') : undefined, mutate };
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy',
}));
vi.mock('@/components/academy/AcademyHome', () => ({ AcademyHome: () => <div data-testid="home" /> }));
vi.mock('@/components/academy/MemberSheet', () => ({ MemberSheet: () => null }));
vi.mock('@/components/academy/AcademyQuickSheets', () => ({
  PeopleSearchSheet: () => null, QuickActionSheet: () => null, SuggestionSheet: () => null, SHEET_HANDOFF_MS: 0,
}));
vi.mock('@/components/tour/CoachTourOffer', () => ({ CoachTourOffer: () => null }));
import { AcademyShell } from '@/components/academy/AcademyShell';

beforeEach(() => { h.failing = ''; h.loading = ''; h.asked = []; h.readiness = undefined; });
afterEach(cleanup);
const open = () => render(
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
    <AcademyShell isManager={false} scopeCoach={false} canEditRoles={false} canViewAs={false} myAthleteId={null} linkTab={null} linkThread={null} />
  </NextIntlClientProvider>,
);

it.each(['/api/academy/home', '/api/academy/coach-tools', '/api/academy/readiness', '/api/academy/threads/inbox', '/api/academy/dispatch'])('%s did not load: words and a retry, and the home stays', async (path) => {
  h.failing = path;
  const { getByText, getByTestId } = open();
  expect(getByText(he.loadError.partial)).toBeTruthy();
  expect(getByTestId('home')).toBeTruthy();
  await act(async () => { getByText(he.loadError.retry).click(); });
  expect(h.asked).toContain(path);
});

it('readiness came without the nights or the new runs: its missing card is said, and the retry reads it again', async () => {
  h.readiness = { today: '2026-12-24', rows: [], alert: null };
  expect(open().queryByText(he.loadError.partial)).toBeNull();
  cleanup();
  h.readiness = { today: '2026-12-24', rows: [], alert: null, gateUnread: true };
  const { getByText } = open();
  await act(async () => { getByText(he.loadError.retry).click(); });
  expect(h.asked).toContain('/api/academy/readiness');
});

it('still on its way: nothing is said', () => {
  h.loading = '/api/academy/home';
  expect(open().queryByText(he.loadError.partial)).toBeNull();
});
