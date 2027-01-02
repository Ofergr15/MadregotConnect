// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

/** The website's one planner has a door with its name in the top row, not one more icon without words. Synthetic data. */
const h = vi.hoisted(() => ({ features: {} as Record<string, boolean>, wide: true }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}), apiFetcher: async () => ({}), preloadApi: () => {},
  useApi: (k: string | null) => ({ data: k?.startsWith('/api/auth/me') ? { role: 'admin', roles: ['admin'] } : k?.includes('permissions') ? { permissions: [] } : undefined, mutate: async () => {} }),
}));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/dashboard', useSearchParams: () => new URLSearchParams() }));
const { Header } = await import('@/components/Header');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const ON = { web_admin: true, web_plan_table: true, web_old_planner_closed: true };
const doors = () => [...document.querySelectorAll<HTMLAnchorElement>('a[href="/dashboard/plan/new"]')];
const named = () => doors().filter((a) => a.closest('nav') === null);
const inNav = () => doors().filter((a) => a.parentElement?.tagName === 'NAV' && a.parentElement.className.includes('md:flex'));
const draw = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Header /></NextIntlClientProvider>);
  await waitFor(() => expect(doors().length).toBeGreaterThan(0));
};

beforeEach(() => {
  resetFeatureCache(); h.features = ON; h.wide = true;
  localStorage.setItem('athlete_id', 'a1'); localStorage.setItem('athlete_email', 'coach@example.com');
  window.matchMedia = ((q: string) => ({ matches: h.wide, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  vi.stubGlobal('fetch', async (u: string) => Response.json(u === '/api/features/me' ? { features: h.features } : {}));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('the planner in the top row', () => {
  it('with the one planner: a button that says מתכנן, once, and the fault report keeps its name for a screen reader', async () => {
    await draw();
    await waitFor(() => expect(named().some((a) => a.textContent === he.nav.planner)).toBe(true));
    expect(inNav()).toHaveLength(0);
    expect(screen.getAllByText(he.nav.review).some((e) => e.className === 'sr-only')).toBe(true);
  });
  it.each([['without the switch', { ...ON, web_old_planner_closed: false }, true], ['on a narrow screen', ON, false]])('%s the row is as before', async (_n, features, wide) => {
    h.features = features as Record<string, boolean>; h.wide = wide as boolean;
    await draw();
    await new Promise((r) => setTimeout(r, 20));
    expect(inNav()).toHaveLength(1);
  });
  it('the page it opens has the same name', () => {
    expect(he.webAdmin.week.title).toBe(he.nav.planner);
    expect(he.webAdmin.nav.workouts).toBe(he.nav.planner);
  });
});
