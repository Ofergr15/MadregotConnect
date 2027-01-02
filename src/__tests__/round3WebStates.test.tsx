// @vitest-environment happy-dom
// Screens that showed nothing, or one sentence for two different things, when a read failed or a list was empty. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ reads: {} as Record<string, { data?: unknown; error?: unknown }>, retried: [] as string[], own: '', params: '' }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (k: string | null) => {
    const key = k && Object.keys(h.reads).find((x) => k.startsWith(x));
    return { data: undefined, error: undefined, isLoading: false, mutate: async () => { if (k) h.retried.push(k); }, ...(key ? h.reads[key] : {}) };
  },
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => h.own }));
vi.mock('@/lib/tour/store', () => ({ useTourPractice: () => false }));
vi.mock('@/components/academy/TraineeHeader', () => ({ TraineeHeader: () => null }));
vi.mock('@/components/academy/book/WeekBoard', () => ({ WeekBoard: ({ athleteId }: { athleteId: string }) => <p>board of {athleteId}</p> }));
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams(h.params) }));

const { default: WeekPage } = await import('@/app/(app)/dashboard/academy/week/page');
const { default: ApprovePage } = await import('@/app/(app)/dashboard/notifications/approve/page');
const { default: TestsPage } = await import('@/app/(app)/dashboard/tests/page');
const { default: PackMovePage } = await import('@/app/(app)/dashboard/staff/pack-move/page');
const { default: DeclarationsPage } = await import('@/app/health-declaration/staff/page');
const { DayPlanner } = await import('@/components/academy/book/DayPlanner');

const err = (status: number) => ({ error: Object.assign(new Error('x'), { status }) });
const draw = (ui: ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const text = () => document.body.textContent ?? '';
const retry = (ui: ReturnType<typeof draw>) => fireEvent.click(ui.getByRole('button', { name: he.loadError.retry }));

beforeEach(() => { h.reads = {}; h.retried = []; h.own = ''; h.params = ''; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the trainee's week", () => {
  const VIEWER = '/api/academy/viewer';
  it('until the person is known: loading, never a white page', () => {
    expect(draw(<WeekPage />).getByRole('status')).toBeTruthy();
  });
  it('the person was not read: said, with a retry', () => {
    h.reads = { [VIEWER]: err(500) };
    retry(draw(<WeekPage />));
    expect(h.retried).toEqual([VIEWER]);
  });
  it('the server knows who it is: their week', () => {
    h.reads = { [VIEWER]: { data: { athleteId: 'a9' } } };
    draw(<WeekPage />);
    expect(text()).toContain('board of a9');
  });
  it('an account with no week of its own: what to do', () => {
    h.reads = { [VIEWER]: { data: { athleteId: null } } };
    fireEvent.click(draw(<WeekPage />).getByRole('button', { name: he.academyWeekPage.toAcademy }));
    expect(router.push).toHaveBeenCalledWith('/dashboard/academy');
  });
  it('the device or the link knows: the board at once', () => {
    h.own = 'a1'; draw(<WeekPage />); expect(text()).toContain('board of a1'); cleanup();
    h.params = 'athleteId=t1'; draw(<WeekPage />); expect(text()).toContain('board of t1');
  });
});

it('planning a day: a failed read has a retry', () => {
  h.reads = { '/api/academy': err(500) };
  const ui = draw(<DayPlanner athleteId="t1" date="2026-12-29" onClose={() => {}} />);
  expect(text()).toContain(he.workoutBook.error.load);
  expect(text()).not.toContain(he.workoutBook.loading);
  retry(ui);
  expect(h.retried).toHaveLength(1);
});

describe.each([
  ['approving notifications', '/api/notifications/approvals', () => <ApprovePage />, 'למי שמאשר התראות בלבד'],
  ['the sign-up tests', '/api/admin/tests', () => <TestsPage />, 'למנהל־העל בלבד'],
])('%s', (_n, key, page, closed) => {
  it('no permission is said as such, with nothing to retry', () => {
    h.reads = { [key]: err(403) };
    const ui = draw(page());
    expect(text()).toContain(closed);
    expect(ui.queryByRole('button')).toBeNull();
  });
  it('a failed read is said as such, with a retry', () => {
    h.reads = { [key]: err(500) };
    const ui = draw(page());
    expect(text()).not.toContain(closed);
    retry(ui);
    expect(h.retried).toEqual([key]);
  });
});

it('the sign-up tests with nothing in them say where to start, and a failed refresh keeps the screen', () => {
  h.reads = { '/api/admin/tests': { data: { checks: [], summary: { pass: 0, warn: 0, fail: 0 }, flows: [], at: '2026-12-27T10:00:00Z' }, ...err(500) } };
  draw(<TestsPage />);
  expect(text()).toContain('אין עדיין בדיקות מוכנות');
  expect(text()).toContain('אין עדיין שלבים במסלול הזה');
  expect(text()).toContain('העדכון האחרון לא נטען');
});

describe('approving notifications, on a page left open', () => {
  const KEY = '/api/notifications/approvals';
  it('the session ended: to sign in again, not "no permission"', () => {
    h.reads = { [KEY]: err(401) };
    const ui = draw(<ApprovePage />);
    expect(text()).not.toContain('למי שמאשר התראות בלבד');
    expect(ui.getByRole('link').getAttribute('href')).toBe('/login');
  });
  it('a failed refresh keeps the screen and says it is not refreshed', () => {
    h.reads = { [KEY]: { data: { mode: 'quality', today: '2026-12-27', days: [], groups: [] }, ...err(500) } };
    const ui = draw(<ApprovePage />);
    expect(text()).toContain('אישור התראות');
    expect(text()).toContain('המסך לא התעדכן');
    retry(ui);
    expect(h.retried).toEqual([KEY]);
  });
});

describe('moving a runner', () => {
  it('nobody to move: what to do; not read: a retry', () => {
    h.reads = { '/api/athletes': { data: { athletes: [] } }, '/api/groups': { data: { groups: [] } } };
    const ui = draw(<PackMovePage />);
    expect(text()).toContain(he.staffPackMove.emptyTitle);
    expect(ui.getByRole('link', { name: he.staffPackMove.toQueue }).getAttribute('href')).toBe('/dashboard/entry-queue');
    cleanup();
    h.reads = { '/api/athletes': err(500) };
    retry(draw(<PackMovePage />));
    expect(h.retried).toEqual(['/api/athletes']);
  });
  it('the packs were not read: said, so "no pack" is not the only thing on offer in silence', () => {
    h.reads = { '/api/athletes': { data: { athletes: [{ id: 'r1', name: 'Runner One', groupId: null, status: 'active' }] } }, '/api/groups': err(500) };
    const ui = draw(<PackMovePage />);
    fireEvent.click(ui.getByRole('button', { name: /Runner One/ }));
    expect(text()).toContain(he.staffPackMove.packsUnread);
    retry(ui);
    expect(h.retried).toEqual(['/api/groups']);
  });
  it('the packs were not read: a runner who has one is not shown as with none', () => {
    h.reads = { '/api/athletes': { data: { athletes: [{ id: 'r1', name: 'Runner One', groupId: 'g1', status: 'active' }] } }, '/api/groups': err(500) };
    const ui = draw(<PackMovePage />);
    expect(text()).not.toContain(he.staffHub.noPack);
    fireEvent.click(ui.getByRole('button', { name: /Runner One/ }));
    expect(text()).not.toContain(`${he.staffPackMove.current}:`);
  });
});

it('the health declarations with nobody in the list: said, and no row of zeros', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ members: [] }));
  draw(<DeclarationsPage />);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(text()).toContain(he.healthDeclaration.staffEmpty);
  expect(text()).not.toContain('0 תקפות');
});
