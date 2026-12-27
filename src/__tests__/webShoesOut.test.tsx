// @vitest-environment happy-dom
// Shoes are out of the website (item 157, owner 25.12), by the app's own switch `native_shoes_hidden`: nothing about shoes is
// drawn or read unless the server says the switch is off. The stored data is not touched. Synthetic data.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import type { ActivityEntry } from '@/components/activity/types';
import type { HistoryItem } from '@/lib/notifications/history';

const h = vi.hoisted(() => ({ features: {} as Record<string, boolean>, inbox: [] as unknown[] }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url?.startsWith('/api/notifications/inbox') ? { items: h.inbox } : undefined, isLoading: false, mutate: async () => {} }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'a1' }));
vi.mock('@/lib/onboarding/use-onboarding', () => ({
  useOnboarding: () => ({ mutate: () => {}, data: { applicable: true, migrated: true, tasks: [], info: [{ key: 'activeShoe', done: true, waiting: false }], pct: 50, doneCount: 1, totalCount: 2 } }),
}));

const { ShoeManager } = await import('@/components/ShoeManager');
const { SetupChecklist } = await import('@/components/onboarding/SetupChecklist');
const { ActivityDetailBody } = await import('@/components/activity/ActivityDetailBody');
const { default: NotificationsPage } = await import('@/app/(app)/dashboard/notifications/page');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const urls: string[] = [];
beforeEach(() => {
  resetFeatureCache(); urls.length = 0; h.features = {}; h.inbox = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    if (url === '/api/features/me') return Response.json({ features: h.features });
    if (url.startsWith('/api/shoes')) return Response.json({ shoes: [{ id: 's1', name: 'Pegasus', distanceLimitKm: 700, alertBeforeKm: 50, retired: false, isActive: true, kmUsed: 12 }] });
    return Response.json({});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const draw = (ui: ReactNode) => render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}>{ui}</NextIntlClientProvider>);
/** The switch was read, and what follows from it was drawn. */
const settled = async () => { await waitFor(() => expect(urls).toContain('/api/features/me')); await new Promise((r) => setTimeout(r, 30)); };
const run = { id: 'r1', athlete_id: 'a1', distance: 8000, duration: 2400, average_pace: 300, start_time: '2026-12-01T05:00:00Z', shoe_name: 'Pegasus', gps_points: [], lap_count: 3 } as unknown as ActivityEntry;
const row = (id: string, kind: string, title: string) => ({ id, kind, title, body: '', url: '/dashboard/profile', sentAt: new Date().toISOString(), unread: true }) as HistoryItem;
const openMore = (ui: ReturnType<typeof draw>) => fireEvent.click(ui.getByText(he.runPage.moreStats));

describe.each([['on', { native_shoes_hidden: true }], ['not known to the server', {}]])('the switch is %s: no shoes', (_n, features) => {
  beforeEach(() => { h.features = features as Record<string, boolean>; });

  it('profile: no card, and the pairs are not even read', async () => {
    const ui = draw(<ShoeManager athleteId="a1" />);
    await settled();
    expect(ui.container.textContent).toBe('');
    expect(urls.some((u) => u.startsWith('/api/shoes'))).toBe(false);
  });
  it('a run: no shoe line, the other numbers stay', async () => {
    const ui = draw(<ActivityDetailBody activity={run} details={null} />);
    await settled(); openMore(ui);
    expect(ui.container.textContent).toContain(he.activities.laps);
    expect(ui.container.textContent).not.toContain('Pegasus');
  });
  it('the setup list: no active shoe row, and no empty heading in its place', async () => {
    const ui = draw(<SetupChecklist onBack={() => {}} onNavigate={() => {}} onPickPhoto={() => {}} />);
    await settled();
    expect(ui.container.textContent).toContain(he.setup.title);
    expect(ui.container.textContent).not.toContain(he.setup.infoActiveShoe);
    expect(ui.container.textContent).not.toContain(he.setup.sectionNotCounted);
  });
  it('the notifications: an old shoe alert is not listed, the rest is', async () => {
    h.inbox = [row('n1', 'shoe_limit', 'SHOE ALERT'), row('n2', 'coach_reply', 'COACH REPLY')];
    const ui = draw(<NotificationsPage />);
    await settled();
    expect(ui.container.textContent).toContain('COACH REPLY');
    expect(ui.container.textContent).not.toContain('SHOE ALERT');
  });
  it('only an unread shoe alert: leaving the page still tells the server it was seen, so no number is left on the bell', async () => {
    h.inbox = [row('n1', 'shoe_limit', 'SHOE ALERT')];
    const ui = draw(<NotificationsPage />);
    await settled();
    expect(urls).not.toContain('/api/notifications/seen');
    ui.unmount();
    await waitFor(() => expect(urls).toContain('/api/notifications/seen'));
  });
});

it('the switch is off: all four are back', async () => {
  h.features = { native_shoes_hidden: false };
  h.inbox = [row('n1', 'shoe_limit', 'SHOE ALERT')];
  const ui = draw(<><ShoeManager athleteId="a1" /><ActivityDetailBody activity={{ ...run, shoe_name: 'Vaporfly' }} details={null} /><SetupChecklist onBack={() => {}} onNavigate={() => {}} onPickPhoto={() => {}} /><NotificationsPage /></>);
  await settled(); openMore(ui);
  await waitFor(() => { for (const s of ['Pegasus', 'Vaporfly', he.setup.infoActiveShoe, 'SHOE ALERT']) expect(ui.container.textContent).toContain(s); });
});
