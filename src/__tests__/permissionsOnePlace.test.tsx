// @vitest-environment happy-dom
// Page permissions and staff alerts are saved from one screen, /dashboard/access. The settings screens show the count and lead
// there with the same role or alert marked. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ params: '', puts: [] as Array<{ url: string; body: unknown }> }));
const DATA: Record<string, unknown> = {
  '/api/admin/roles': { people: [] }, '/api/admin/access': { grants: {}, log: [] },
  '/api/admin/tab-permissions': { permissions: [{ role: 'coach', tab: 'dashboard', enabled: true }] },
  '/api/admin/notifications': { migrated: true, roles: [{ role: 'coach', people: 1 }], kinds: [
    { kind: 'bug', label: 'Bug', hint: '', roles: { coach: true }, recipients: [{ name: 'Dana', muted: false, devices: 0 }] },
    { kind: 'pain', label: 'Pain', hint: '', roles: {}, recipients: [] },
  ] },
};
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}), useApi: (k: string | null) => ({ data: k ? DATA[k] : undefined, isLoading: false, mutate: async () => {} }) }));
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams(h.params) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'a1' }));
const { default: AccessPage } = await import('@/app/(app)/dashboard/access/page');
const { default: SettingsPage } = await import('@/app/(app)/dashboard/settings/page');

const show = async (ui: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); }); };
const selected = () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
const link = (href: string) => document.querySelector(`a[href="${href}"]`);

beforeEach(() => {
  h.params = ''; h.puts = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') h.puts.push({ url, body: JSON.parse(init.body!) });
    return Response.json(url === '/api/admin/tab-permissions' ? DATA[url] : { permissions: [{ role: 'coach', tab: 'practice', enabled: false }] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('opened from a role in the settings: the pages tab, that role marked, and "back" returns there', async () => {
  h.params = 'tab=pages&role=coach&from=tabs';
  await show(<AccessPage />);
  expect(selected()).toBe('עמודים');
  const marked = [...document.querySelectorAll('button.ring-2')].map((b) => b.textContent);
  expect(marked).toHaveLength(16);
  expect(new Set(marked.map((m) => m!.replace('+ ', '')))).toEqual(new Set([he.roleTabs.role_coach]));
  expect(link('/dashboard/settings?tab=tabs')).toBeTruthy();
});
it('opened from an alert: that alert is marked, and one that reaches no phone says so', async () => {
  h.params = 'tab=alerts&kind=bug&from=notifRouting';
  await show(<AccessPage />);
  expect(selected()).toBe('התראות');
  const marked = document.querySelectorAll('section.ring-2');
  expect(marked).toHaveLength(1);
  expect(marked[0].textContent).toContain('Dana (ללא מכשיר)');
  expect(marked[0].textContent).toContain(he.roleTabs.reachesNobody);
});
it('opened plainly or with an unknown tab: as before', async () => {
  h.params = 'tab=nonsense&from=https://x.test';
  await show(<AccessPage />);
  expect(selected()).toBe('אנשים');
  expect(link('/dashboard/coach-tools')).toBeTruthy();
});
it('the settings screen counts the website pages, leads there, and still saves the mobile tabs', async () => {
  h.params = 'tab=tabs';
  await show(<SettingsPage />);
  await vi.waitFor(() => expect(link('/dashboard/access?tab=pages&role=coach&from=tabs')?.textContent).toContain('1 מתוך 16'), { timeout: 15_000 });
  expect(link('/dashboard/access?tab=pages&role=admin&from=tabs')).toBeNull();
  expect(document.querySelector(`[aria-label="${he.settings.web}"]`)).toBeNull();
  for (const b of document.querySelectorAll(`button[aria-label="${he.settings.mobile}"]`)) await act(async () => { fireEvent.click(b); });
  expect(link('/dashboard/access?tab=pages&role=coach&from=tabs')).toBeNull(); // a change waits for "save"
  await act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === he.common.save)!); });
  expect(h.puts).toEqual([{ url: '/api/admin/mobile-tab-permissions', body: { role: 'coach', tab: 'practice', enabled: true } }]);
}, 30_000);
