// @vitest-environment happy-dom
/**
 * Task 250 — ניהול ← כלי צוות ← מחכה לך: the manager-home API (#248) as one page, each kind
 * with its action. Pins: the mapping (lib/admin/waiting-view), the page's states, that a
 * refused caller sees no names, that the money row is absent (not 0) when the API hides
 * it, that the route refuses a plain member, and that the page sits behind the staff gate.
 */
import { cleanup, render as rtlRender } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitingRows, WAITING_HREF, type ManagerHome } from '@/lib/admin/waiting-view';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';
import { MANAGE_GROUPS } from '@/lib/admin/manage-groups';

const h = vi.hoisted(() => ({ state: {} as { data?: unknown; error?: unknown; isLoading?: boolean } }));
vi.mock('@/lib/api', () => ({ useApi: () => h.state }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false, useFeatureState: () => false }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { default: WaitingPage } = await import('@/app/(app)/dashboard/staff/waiting/page');
afterEach(() => { cleanup(); h.state = {}; });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}>{el}</NextIntlClientProvider>);

const home = (over: Partial<ManagerHome['waiting']> = {}): ManagerHome => ({
  urgent: [
    { kind: 'pain', id: 'f1', athleteId: 'a1', name: 'Dana Test', since: '2026-11-27T08:00:00Z', hoursWaiting: 26 },
    { kind: 'pain', id: 'f2', athleteId: 'a1', name: 'Dana Test', since: '2026-11-27T09:00:00Z', hoursWaiting: 25 },
    { kind: 'request', id: 'r1', athleteId: null, name: 'New Person', since: '2026-11-25T08:00:00Z', hoursWaiting: 74 },
  ],
  waiting: { join: 2, pain: 1, unpaid: 3, total: 6, oldestDays: { join: 3, pain: 1, unpaid: 0 }, ...over },
  week: { weekStart: '2026-11-23', totals: { members: 3, ran: 2, notYet: 1 }, groups: [
    { groupId: 'g1', name: 'SUB 2:30', lane: 1, hex: '#1525FF', members: 2, ran: 2, notYet: 0 },
    { groupId: null, name: null, lane: null, hex: '#9ca3af', members: 1, ran: 0, notYet: 1 },
  ] },
  rules: { painHours: 4, requestHours: 48 },
  at: '2026-11-28T10:00:00Z',
});

describe('waiting-view', () => {
  it('pain first, then joins, then money; each with its existing screen as the action', () => {
    const rows = waitingRows(home());
    expect(rows.map((r) => [r.kind, r.count, r.href])).toEqual([
      ['pain', 1, '/dashboard/workout-feedback'],
      ['join', 2, '/dashboard/entry-queue?at=mine'],
      ['unpaid', 3, '/dashboard/settings?tab=store'],
    ]);
  });

  it('urgent names are per kind and once per person', () => {
    const rows = waitingRows(home());
    expect(rows[0].urgentNames).toEqual(['Dana Test']);
    expect(rows[1].urgentNames).toEqual(['New Person']);
    expect(rows[2].urgentNames).toEqual([]);
  });

  it('a caller with no money screen gets no money row at all (not a 0)', () => {
    const rows = waitingRows(home({ unpaid: null, total: 3, oldestDays: { join: 3, pain: 1, unpaid: null } }));
    expect(rows.map((r) => r.kind)).toEqual(['pain', 'join']);
  });

  it('oldest days only when something waits', () => {
    const rows = waitingRows(home({ join: 0 }));
    expect(rows.find((r) => r.kind === 'join')?.oldestDays).toBeNull();
    expect(rows.find((r) => r.kind === 'pain')?.oldestDays).toBe(1);
  });

  it('every action is an existing staff screen, never an API', () => {
    for (const href of Object.values(WAITING_HREF)) expect(href).toMatch(/^\/dashboard\//);
  });
});

describe('the page', () => {
  it('loading', () => {
    h.state = { isLoading: true };
    expect(render(<WaitingPage />).getByTestId('waiting-loading')).toBeTruthy();
  });

  it('refused (403): says it is for managers, shows no names and no rows', () => {
    h.state = { error: Object.assign(new Error('Request failed: 403'), { status: 403 }) };
    const { container } = render(<WaitingPage />);
    expect(container.textContent).toContain('למנהלי המועדון בלבד');
    expect(container.querySelectorAll('li[data-kind]')).toHaveLength(0);
    expect(container.textContent).not.toContain('Dana Test');
  });

  it('other failure: a retry message, never "nothing waits"', () => {
    h.state = { error: Object.assign(new Error('Request failed: 500'), { status: 500 }) };
    const text = render(<WaitingPage />).container.textContent ?? '';
    expect(text).toContain('לא הצלחנו לטעון');
    expect(text).not.toContain('אין כרגע שום דבר');
  });

  it('rows with their action buttons, urgent names, and the week by pack', () => {
    h.state = { data: home() };
    const { container } = render(<WaitingPage />);
    const kinds = [...container.querySelectorAll('li[data-kind]')].map((li) => li.getAttribute('data-kind'));
    expect(kinds).toEqual(['pain', 'join', 'unpaid']);
    const hrefs = [...container.querySelectorAll('li[data-kind] a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/dashboard/workout-feedback', '/dashboard/entry-queue?at=mine', '/dashboard/settings?tab=store']);
    expect(container.textContent).toContain('Dana Test');
    expect(container.textContent).toContain('דבוקה 1');
    expect(container.textContent).toContain('בלי דבוקה');
    expect(container.textContent).toContain('6 דברים מחכים לך');
    expect(container.textContent).toContain('הוותיק ביותר מחכה 3 ימים');
  });

  it('English locale renders from the same keys', () => {
    h.state = { data: home() };
    const text = render(<WaitingPage />, 'en').container.textContent ?? '';
    expect(text).toContain('6 things are waiting for you');
    expect(text).toContain('Join requests');
  });

  it('a kind with nothing waiting has no action button', () => {
    h.state = { data: home({ join: 0, pain: 0, unpaid: 0, total: 0 }) };
    const { container } = render(<WaitingPage />);
    expect(container.querySelectorAll('li[data-kind] a')).toHaveLength(0);
    expect(container.textContent).toContain('אין כרגע שום דבר שמחכה לך');
  });

  it('academy manager: no money row on the page', () => {
    h.state = { data: home({ unpaid: null, total: 3, oldestDays: { join: 3, pain: 1, unpaid: null } }) };
    const { container } = render(<WaitingPage />);
    expect(container.querySelector('li[data-kind="unpaid"]')).toBeNull();
  });
});

describe('who may open it', () => {
  it('the page is behind the staff gate; a plain member is shown the staff-only notice', () => {
    expect(isStaffOnlyPath('/dashboard/staff/waiting')).toBe(true);
    expect(mayOpenStaffPage({ role: 'athlete', roles: ['athlete'] }, '/dashboard/staff/waiting')).toBe(false);
    expect(mayOpenStaffPage({ role: 'coach', roles: ['coach'] }, '/dashboard/staff/waiting')).toBe(true);
  });

  it('the hub lists it under כלי צוות', () => {
    const staff = MANAGE_GROUPS.find((g) => g.key === 'staff');
    expect(staff?.items.map((i) => i.href)).toContain('/dashboard/staff/waiting');
  });

  it('the API refuses a plain member (no names leave the server)', async () => {
    vi.resetModules();
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'm', role: 'athlete', roles: ['athlete'], isSuperUser: false, isStaff: false } }),
    }));
    const from = vi.fn();
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
    const { GET } = await import('@/app/api/admin/manager-home/route');
    const res = await GET(new Request('http://x/api/admin/manager-home'));
    expect(res.status).toBe(403);
    expect(from).not.toHaveBeenCalled();
    vi.doUnmock('@/lib/auth/self-or-staff');
    vi.doUnmock('@/lib/supabase/server');
  }, 120_000);   // imports the real route module; slow on a loaded machine
});
