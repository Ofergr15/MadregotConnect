// @vitest-environment happy-dom
/**
 * Task 251 — ניהול ← כלי צוות ← מי עוד לא רץ, over #254's list + dry-run message. Pins:
 * the chips and labels, that the composer only ever posts dryRun:true and shows the
 * preview + how each person would get it, the refusals in words, that a refused caller
 * sees no names, and — through the real requireStaffCaller with a member's session —
 * that both APIs refuse a plain member before any read.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { dryRunBody, dryRunErrorKey, filterChips, shortDay, splitNotRun, type DryRunResult } from '@/lib/admin/not-run-view';
import type { NotRunResult } from '@/lib/admin/not-run';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';
import { MANAGE_GROUPS } from '@/lib/admin/manage-groups';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown; isLoading?: boolean }>, keys: [] as string[] }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string) => { h.keys.push(k); return h.byKey[k] ?? h.byKey['*'] ?? {}; },
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { default: NotRunPage } = await import('@/app/(app)/dashboard/staff/not-run/page');
afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; vi.unstubAllGlobals(); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}>{el}</NextIntlClientProvider>);

const G1 = '11111111-1111-4111-8111-111111111111';
const list: NotRunResult = {
  weekStart: '2026-11-23', filter: { kind: 'all' }, total: { members: 5, notRun: 3 },
  groups: [
    { groupId: G1, name: 'SUB 2:30', lane: 1, members: 3, notRun: 2, people: [
      { id: 'a', name: 'Avi Test', groupId: G1, lastRunDate: '2026-11-20' },
      { id: 'b', name: 'Bat Test', groupId: G1, lastRunDate: null },
    ] },
    { groupId: null, name: null, lane: null, members: 2, notRun: 1, people: [{ id: 'c', name: 'Chen Test', groupId: null, lastRunDate: '2026-11-02' }] },
  ],
};
/** The same list with `ids` marked as having nothing connected. */
const marked = (...ids: string[]): NotRunResult => ({
  ...list, groups: list.groups.map((g) => ({ ...g, people: g.people.map((p) => (ids.includes(p.id) ? { ...p, notConnected: true as const } : p)) })),
});
const withBare = marked('b');
const dry: DryRunResult = {
  dryRun: true, sent: 0, recipients: 3,
  preview: { he: { title: 'הודעה מהמאמן', body: 'ריצה מחר' }, en: { title: 'Message from the coach', body: 'run tomorrow' } },
  push: [{ id: 'a', name: 'Avi Test' }], inboxOnly: [{ id: 'b', name: 'Bat Test' }], muted: [{ id: 'c', name: 'Chen Test' }],
  limit: { perHour: 20, used: 1 },
};

describe('not-run-view', () => {
  it('short day from the runner\'s own date; none stays none', () => {
    expect(shortDay('2026-11-03')).toBe('3.11');
    expect(shortDay(null)).toBeNull();
  });
  it('chips: everyone first, then packs as listed, no pack as "none"', () => {
    expect(filterChips(list).map((c) => [c.value, c.count])).toEqual([['all', 3], [G1, 2], ['none', 1]]);
  });
  it('nothing connected: apart from who has not run, and out of the counts', () => {
    const s = splitNotRun(withBare);
    expect(s.groups.map((g) => [g.notRun, g.people.map((p) => p.id)])).toEqual([[1, ['a']], [1, ['c']]]);
    expect([s.notRun, s.members, s.notConnected.map((p) => [p.id, p.pack])]).toEqual([2, 5, [['b', 'SUB 2:30']]]);
    expect(filterChips(withBare).map((c) => c.count)).toEqual([2, 1, 1]);
  });
  it('the body is always a dry run; "all" sends no group', () => {
    expect(dryRunBody('x', 'all')).toEqual({ text: 'x', dryRun: true });
    expect(dryRunBody('x', G1)).toEqual({ text: 'x', group: G1, dryRun: true });
  });
  it('refusals map to their messages', () => {
    expect([409, 429, 403, 401, 400, 500].map(dryRunErrorKey)).toEqual(['migration', 'limit', 'staffOnly', 'staffOnly', 'invalid', 'failed']);
  });
});

describe('the page', () => {
  it('refused (403): staff-only notice, no names, no composer', () => {
    h.byKey['*'] = { error: Object.assign(new Error('403'), { status: 403 }) };
    const { container } = render(<NotRunPage />);
    expect(container.textContent).toContain('לצוות המועדון בלבד');
    expect(container.textContent).not.toContain('Avi Test');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('nothing connected: a group of their own, and "everyone has run" is not said over it', () => {
    h.byKey['*'] = { data: withBare };
    const first = render(<NotRunPage />).container;
    expect(first.textContent).toContain('2 מתוך 5 עוד לא רצו השבוע');
    const own = first.querySelector('[data-testid="not-connected"]')!;
    expect(own.textContent).toContain('בלי שעון מחובר · 1');
    expect(own.textContent).toContain('לא ידוע אם רצו');
    expect([...own.querySelectorAll('li')].map((li) => li.getAttribute('data-person'))).toEqual(['b']);
    expect(first.querySelectorAll('li[data-person="b"]')).toHaveLength(1);
    cleanup();

    h.byKey['*'] = { data: marked('a', 'b', 'c') };
    const none = render(<NotRunPage />).container;
    expect(none.textContent).toContain('כל מי שיש להם שעון מחובר כבר רצו השבוע');
    expect(none.textContent).not.toContain('כולם כבר רצו השבוע');
    expect(none.querySelector('textarea')).toBeNull();
    cleanup();

    h.byKey['*'] = { data: { ...marked('a', 'b', 'c'), total: { members: 3, notRun: 3 } } };
    expect(render(<NotRunPage />).container.textContent).not.toContain('כבר רצו השבוע');
  });

  it('lists who has not run per pack with the last run day', () => {
    h.byKey['*'] = { data: list };
    const { container } = render(<NotRunPage />);
    const text = container.textContent ?? '';
    expect(text).toContain('3 מתוך 5 עוד לא רצו השבוע');
    expect([...container.querySelectorAll('li[data-person]')].map((li) => li.getAttribute('data-person'))).toEqual(['a', 'b', 'c']);
    expect(text).toContain('ריצה אחרונה: 20.11');
    expect(text).toContain('בלי ריצה ב-60 הימים האחרונים');
    expect(text).toContain('בלי דבוקה');
  });

  it('picking a pack asks the API for that pack', () => {
    h.byKey['*'] = { data: list };
    const { getAllByRole } = render(<NotRunPage />);
    fireEvent.click(getAllByRole('radio')[1]);
    expect(h.keys).toContain(`/api/admin/not-run?group=${G1}`);
  });

  it('everyone ran: says so, no composer', () => {
    h.byKey['*'] = { data: { ...list, total: { members: 5, notRun: 0 }, groups: [] } };
    const { container } = render(<NotRunPage />);
    expect(container.textContent).toContain('כולם כבר רצו השבוע');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('the composer posts a dry run only and shows the preview and who gets it how', async () => {
    h.byKey['*'] = { data: list };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(dry), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { container, getByRole, findByTestId } = render(<NotRunPage />);
    const button = getByRole('button', { name: 'תצוגה מקדימה (בלי לשלוח)' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);                       // nothing to check yet
    fireEvent.change(container.querySelector('textarea')!, { target: { value: '  ריצה מחר  ' } });
    fireEvent.click(button);
    const out = await findByTestId('dryrun-result');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/admin/not-run/message');
    expect(JSON.parse(String(init.body))).toEqual({ text: 'ריצה מחר', dryRun: true });
    expect(out.textContent).toContain('הודעה מהמאמן');
    expect(out.textContent).toContain('3 נמענים · 1 בהתראה · 1 רק בתיבה באפליקציה · 1 כיבו הודעות מהמאמן');
    expect([...out.querySelectorAll('[data-via]')].map((p) => p.getAttribute('data-via'))).toEqual(['viaPush', 'viaInbox', 'viaMuted']);
    expect(out.textContent).toContain('נשלחו: 0');
  });

  it.each([[409, 'מיגרציה 325'], [429, 'מגבלת הבדיקות'], [403, 'רק צוות המועדון']])('a %s refusal is said in words', async (status, words) => {
    h.byKey['*'] = { data: list };
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    const { container, getByRole, findByRole } = render(<NotRunPage />);
    fireEvent.change(container.querySelector('textarea')!, { target: { value: 'x' } });
    fireEvent.click(getByRole('button', { name: 'תצוגה מקדימה (בלי לשלוח)' }));
    await waitFor(async () => expect((await findByRole('alert')).textContent).toContain(words));
  });

  it('English renders from the same keys', () => {
    h.byKey['*'] = { data: list };
    expect(render(<NotRunPage />, 'en').container.textContent).toContain("3 of 5 haven't run this week");
  });
});

describe('who may open it', () => {
  it('behind the staff gate and in the כלי צוות hub', () => {
    expect(isStaffOnlyPath('/dashboard/staff/not-run')).toBe(true);
    expect(mayOpenStaffPage({ role: 'athlete', roles: ['athlete'] }, '/dashboard/staff/not-run')).toBe(false);
    expect(MANAGE_GROUPS.find((g) => g.key === 'staff')?.items.map((i) => i.href)).toContain('/dashboard/staff/not-run');
  });

  it('both APIs refuse a plain member through the real staff gate, before any read', async () => {
    vi.resetModules();
    vi.doMock('@/lib/auth-session', () => ({
      requireSession: async () => ({ ok: true, user: { email: 'm@x.test', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 'm1', role: 'athlete', roles: ['athlete'], isCoreRunner: false } }),
      authError: () => new Response('no', { status: 401 }),
    }));
    vi.doMock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
    const from = vi.fn();
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
    const { GET } = await import('@/app/api/admin/not-run/route');
    const { POST } = await import('@/app/api/admin/not-run/message/route');
    const auth = { authorization: 'Bearer member' };
    expect((await GET(new Request('http://x/api/admin/not-run', { headers: auth }))).status).toBe(403);
    expect((await POST(new Request('http://x/api/admin/not-run/message', { method: 'POST', headers: auth, body: JSON.stringify({ text: 'x' }) }))).status).toBe(403);
    expect(from).not.toHaveBeenCalled();
    vi.doUnmock('@/lib/auth-session'); vi.doUnmock('@/lib/maintenance'); vi.doUnmock('@/lib/supabase/server');
  }, 120_000);   // imports the real route modules; slow on a loaded machine
});
