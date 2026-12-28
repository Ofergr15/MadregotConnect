// @vitest-environment happy-dom
// `analytics_id_only`: what the website tells PostHog about who is signed in. FIXTURE only; PostHog is a stand-in.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { analyticsIdentity } from '@/lib/analytics/identity';

const h = vi.hoisted(() => ({ identify: vi.fn(), features: vi.fn(), user: null as unknown, path: '/home' }));
vi.mock('next/navigation', () => ({ usePathname: () => h.path }));
vi.mock('@/lib/analytics/posthog', () => ({
  withPostHog: (fn: (p: unknown) => void) => fn({ identify: h.identify }),
  withLoadedPostHog: () => {},
}));
vi.mock('@/lib/features/use-feature', () => ({ loadFeatures: h.features }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: {
  getSession: async () => ({ data: { session: h.user ? { user: h.user } : null } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
} }) }));
import { PostHogIdentity } from '@/components/PostHogIdentity';

const USER = { id: 'u-1', email: 'dana@example.test', user_metadata: { full_name: 'Dana Levi' } };
const NAMED = ['u-1', { name: 'Dana Levi', email: 'dana@example.test', athlete_id: 'a-1', account_type: 'athlete' }];
const BY_ID = ['u-1', { athlete_id: 'a-1', account_type: 'athlete' }];

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_fixture');
  h.identify.mockReset(); h.features.mockReset(); h.user = USER; h.path = '/home';
  localStorage.clear(); localStorage.setItem('athlete_id', 'a-1'); localStorage.setItem('athlete_name', 'Dana Levi');
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });
const open = () => act(async () => { render(<PostHogIdentity />); });

it('on: the id only, never a name or an address', async () => {
  h.features.mockResolvedValue({ analytics_id_only: true });
  await open();
  expect(h.identify.mock.calls).toEqual([BY_ID]);
});

it('off: name and email as before, once the answer is in', async () => {
  h.features.mockResolvedValue({ analytics_id_only: false });
  await open();
  expect(h.identify.mock.calls).toEqual([BY_ID, NAMED]);
});

it('not read: the id only', async () => {
  h.features.mockResolvedValue({});
  await open();
  expect(h.identify.mock.calls).toEqual([BY_ID]);
});

it('no session: the switches are not asked, so the answer for a signed-out browser is not kept for the page', async () => {
  h.user = null;
  await open();
  expect(h.features).not.toHaveBeenCalled();
  expect(h.identify.mock.calls).toEqual([['a-1', { athlete_id: 'a-1', account_type: 'athlete' }]]);
});

it('an address is not used as an id either, unless the switch is off', () => {
  const staff = { athleteId: null, name: null, email: 'Coach@example.test', accountType: 'staff' as const };
  expect(analyticsIdentity(null, staff, true)).toBeNull();
  expect(analyticsIdentity(null, staff, null)).toBeNull();
  expect(analyticsIdentity(null, staff, false)?.distinctId).toBe('staff:coach@example.test');
});

it.each(['/', '/auth/resolve'])('%s: the switches are not asked for there, and the next page asks', async (path) => {
  h.path = path; h.features.mockResolvedValue({ analytics_id_only: false });
  const page = render(<PostHogIdentity />);
  await act(async () => {});
  expect(h.features).not.toHaveBeenCalled();
  expect(h.identify.mock.calls).toEqual([BY_ID]);
  h.path = '/home';
  await act(async () => { page.rerender(<PostHogIdentity />); });
  expect(h.features).toHaveBeenCalled();
  expect(h.identify.mock.calls.at(-1)).toEqual(NAMED);
});
