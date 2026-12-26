// @vitest-environment happy-dom
// Management switches and lists whose save failed in silence. Each is asked with a refusal, with no answer at all, and
// with a good save, which must say nothing. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({
  write: 'refuse' as 'refuse' | 'throw' | 'ok', writes: 0,
  data: {
    '/api/admin/tab-permissions': { permissions: [] },
    '/api/coach-space/switch': { on: false, canToggle: true },
    '/api/maintenance': { maintenance: false, allowlist: [], superUser: true },
    '/api/quality-session/photos': { card: { id: 'c1', link: 'https://example.com/album', media: [] } },
    '/api/admin/celebrations': { today: '2026-12-24', items: [], birthdayDays: 1 },
  } as Record<string, unknown>,
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: h.data[(key ?? '').split('?')[0]], isLoading: false, mutate: async () => {} }),
}));
import { PagesTab } from '@/components/access/RoleTabs';
import { CoachSpaceSwitchRow } from '@/components/coach-space/CoachSpaceSwitchRow';
import { MaintenanceRow } from '@/components/MaintenanceToggle';
import { SessionPhotos } from '@/components/quality-session/SessionPhotos';
import CelebrationsPage from '@/app/(app)/dashboard/content/celebrations/page';

beforeEach(() => {
  h.writes = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { method?: string }) => {
    if (init?.method) h.writes += 1;
    if (h.write === 'throw') throw new TypeError('offline');
    return new Response(JSON.stringify({ on: true, canToggle: true }), { status: h.write === 'ok' ? 200 : 503 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const alerts = () => Array.from(document.querySelectorAll('[role="alert"]')).map((e) => e.textContent);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
async function press(node: React.ReactElement, find: () => Element | null | undefined, yes?: () => Element | null | undefined) {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
  expect(find()).toBeTruthy();
  await act(async () => { fireEvent.click(find()!); });
  // The sheet's code is fetched the first time it opens.
  if (yes) { await vi.waitFor(() => expect(yes()).toBeTruthy()); expect(h.writes).toBe(0); await act(async () => { fireEvent.click(yes()!); }); }
  await vi.waitFor(() => expect(h.writes).toBe(1));
}

describe.each(['refuse', 'throw', 'ok'] as const)('the server: %s', (write) => {
  beforeEach(() => { h.write = write; });
  const said = (words: string) => vi.waitFor(() => expect(alerts()).toEqual(write === 'ok' ? [] : [words]));
  const SAVE = he.manageMembersSheets.saveFailed;

  it('which role sees a page', async () => { await press(<PagesTab />, () => button(`+ ${he.roleTabs.role_coach}`)); await said(SAVE); });
  it('the coach space switch', async () => { await press(<CoachSpaceSwitchRow />, () => document.querySelector('[role="switch"]')); await said(SAVE); });
  it('the maintenance switch', async () => { await press(<MaintenanceRow />, () => document.querySelector('[role="switch"]')); await said(SAVE); });
  it('how long a birthday stays', async () => { await press(<CelebrationsPage />, () => document.querySelectorAll('[role="tab"]')[2]); await said(SAVE); });
  it('taking the photos off the feed: "removed" only when they were', async () => {
    await press(<SessionPhotos date="2026-12-22" />, () => button(he.sessionPhotos.remove),
      () => Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent === he.sessionPhotos.remove));
    await said(he.notificationRouting.actionFailed);
    expect(document.body.textContent?.includes(he.sessionPhotos.removed)).toBe(write === 'ok');
  });
});
