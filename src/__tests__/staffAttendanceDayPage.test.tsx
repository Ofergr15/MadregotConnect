// @vitest-environment happy-dom
/**
 * Task 255 — ניהול ← כלי צוות ← נוכחות לפי יום, over #301's GET /api/attendance/checkins.
 * Pins: the day stepper never passes today, each row's state, that "הגיע" / "לא הגיע" /
 * "לאשר את כולם" write the coach's mark through PUT /api/attendance/presence with the day's
 * plan-week key, the pre-migration note, and that a member is refused by both routes.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { confirmAllBody, hhmm, markBody, rowState, shiftDate, type DayView } from '@/lib/attendance/day-view';
import { israelToday } from '@/lib/utils';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';
import { MANAGE_GROUPS } from '@/lib/admin/manage-groups';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, keys: [] as string[] }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string) => { h.keys.push(k); return { mutate: async () => undefined, ...(h.byKey[k] ?? h.byKey['*'] ?? {}) }; },
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { default: Page } = await import('@/app/(app)/dashboard/staff/attendance-day/page');
afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; vi.unstubAllGlobals(); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333', D = '44444444-4444-4444-8444-444444444444';
const view: DayView = {
  date: '2026-11-26', weekStart: '2026-11-22', day: 4, checkedIn: 3, needsConfirm: 2,
  rows: [
    { athleteId: A, name: 'Avi Test', groupId: null, selfCheckedInAt: '2026-11-26T04:12:00Z', coachMark: null, needsConfirm: true },
    { athleteId: B, name: 'Bat Test', groupId: null, selfCheckedInAt: '2026-11-26T04:20:00Z', coachMark: false, needsConfirm: true },
    { athleteId: C, name: 'Chen Test', groupId: null, selfCheckedInAt: '2026-11-26T04:05:00Z', coachMark: true, needsConfirm: false },
    { athleteId: D, name: 'Dor Test', groupId: null, selfCheckedInAt: null, coachMark: false, needsConfirm: false },
  ],
};

describe('day-view', () => {
  it('the stepper never goes past today', () => {
    expect(shiftDate('2026-11-26', -1, '2026-11-28')).toBe('2026-11-25');
    expect(shiftDate('2026-11-28', 1, '2026-11-28')).toBe('2026-11-28');
    expect(shiftDate('2026-12-31', 1, '2027-01-05')).toBe('2027-01-01');
  });
  it('row states', () => {
    expect(view.rows.map(rowState)).toEqual(['toConfirm', 'selfAbsent', 'present', 'absent']);
  });
  it('confirm-all takes only waiting check-ins the coach has not marked absent', () => {
    expect(confirmAllBody(view)).toEqual({ weekStart: '2026-11-22', day: 4, marks: [{ athleteId: A, present: true }] });
    expect(confirmAllBody({ ...view, rows: [view.rows[2]] })).toBeNull();
  });
  it('a single mark carries the plan-week key; null unmarks', () => {
    expect(markBody(view, A, null)).toEqual({ athleteId: A, weekStart: '2026-11-22', day: 4, present: null });
  });
  it('check-in time in Israel', () => {
    expect(hhmm('2026-11-26T04:12:00Z')).toBe('06:12');
  });
});

describe('the page', () => {
  it('asks for today first, and steps back a day', () => {
    h.byKey['*'] = { data: view };
    const { getByRole } = render(<Page />);
    expect(h.keys[0]).toBe(`/api/attendance/checkins?date=${israelToday()}`);
    expect((getByRole('button', { name: 'היום הבא' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(getByRole('button', { name: 'היום הקודם' }));
    expect(h.keys.at(-1)).toBe(`/api/attendance/checkins?date=${shiftDate(israelToday(), -1, israelToday())}`);
  });

  it('rows in the API\'s order with their state and summary', () => {
    h.byKey['*'] = { data: view };
    const { container } = render(<Page />);
    expect([...container.querySelectorAll('li[data-athlete]')].map((li) => li.getAttribute('data-state'))).toEqual(['toConfirm', 'selfAbsent', 'present', 'absent']);
    expect(container.textContent).toContain('3 עשו צ׳ק־אין · 2 מחכים לאישור');
    expect(container.textContent).toContain('צ׳ק־אין 06:12 · מחכה לאישור');
  });

  it('"הגיע" writes the coach\'s mark for that row', async () => {
    h.byKey['*'] = { data: view };
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<Page />);
    const row = container.querySelector(`li[data-athlete="${A}"]`)!;
    fireEvent.click([...row.querySelectorAll('button')].find((b) => b.textContent === 'הגיע')!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual(['/api/attendance/presence', 'PUT', { athleteId: A, weekStart: '2026-11-22', day: 4, present: true }]);
  });

  it('"לאשר את כולם" sends one bulk PUT', async () => {
    h.byKey['*'] = { data: view };
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { getByRole } = render(<Page />);
    fireEvent.click(getByRole('button', { name: 'לאשר את כולם (1)' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual(confirmAllBody(view));
  });

  it('before migration 352 it says so and still shows the coach\'s marks', () => {
    h.byKey['*'] = { data: { ...view, migrationPending: true, rows: [view.rows[3]], checkedIn: 0, needsConfirm: 0 } };
    const { container } = render(<Page />);
    expect(container.textContent).toContain('מיגרציה 352');
    expect(container.querySelectorAll('li[data-athlete]')).toHaveLength(1);
  });

  it('refused (403): staff-only notice, no names', () => {
    h.byKey['*'] = { error: Object.assign(new Error('403'), { status: 403 }) };
    const { container } = render(<Page />);
    expect(container.textContent).toContain('לצוות המועדון בלבד');
    expect(container.textContent).not.toContain('Avi Test');
  });

  it('English renders from the same keys', () => {
    h.byKey['*'] = { data: view };
    expect(render(<Page />, 'en').container.textContent).toContain('3 checked in · 2 waiting to confirm');
  });
});

describe('who may use it', () => {
  it('behind the staff gate and in the כלי צוות hub', () => {
    expect(isStaffOnlyPath('/dashboard/staff/attendance-day')).toBe(true);
    expect(mayOpenStaffPage({ role: 'athlete', roles: ['athlete'] }, '/dashboard/staff/attendance-day')).toBe(false);
    expect(MANAGE_GROUPS.find((g) => g.key === 'staff')?.items.map((i) => i.href)).toContain('/dashboard/staff/attendance-day');
  });

  it('a plain member is refused by the day read and the mark write, before any read', async () => {
    vi.resetModules();
    vi.doMock('@/lib/auth-session', () => ({
      requireSession: async () => ({ ok: true, user: { email: 'm@x.test', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 'm1', role: 'runner', roles: ['runner'], isCoreRunner: false } }),
      authError: () => new Response('no', { status: 401 }),
    }));
    vi.doMock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
    const from = vi.fn();
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
    const { GET } = await import('@/app/api/attendance/checkins/route');
    const { PUT } = await import('@/app/api/attendance/presence/route');
    const auth = { authorization: 'Bearer m' };
    expect((await GET(new Request('http://x/api/attendance/checkins', { headers: auth }))).status).toBe(403);
    expect((await PUT(new Request('http://x/api/attendance/presence', { method: 'PUT', headers: auth, body: JSON.stringify(markBody(view, A, true)) }))).status).toBe(403);
    expect(from).not.toHaveBeenCalled();
    vi.doUnmock('@/lib/auth-session'); vi.doUnmock('@/lib/maintenance'); vi.doUnmock('@/lib/supabase/server');
  }, 120_000);   // imports the real route modules; slow on a loaded machine
});
