// @vitest-environment happy-dom
/**
 * Task 252 — ניהול ← כלי צוות ← העברת רץ לדבוקה, over #260's POST /api/admin/pack-move.
 * Pins: the real move is only reachable after a dry run whose summary is on screen (from/to,
 * from-date, the watch line, a cancelled Saturday change, the notification), the second
 * request is the same body with dryRun:false, refusals are said in words, and a plain member
 * is refused by the route through the real staff gate before any read.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { movableRunners, moveErrorKey, moveRequest, watchLine } from '@/lib/groups/pack-move-view';
import type { MoveSummary } from '@/lib/groups/pack-move-api';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';
import { MANAGE_GROUPS } from '@/lib/admin/manage-groups';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }> }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string) => ({ mutate: async () => undefined, ...(h.byKey[k] ?? {}) }),
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { default: PackMovePage } = await import('@/app/(app)/dashboard/staff/pack-move/page');
afterEach(() => { cleanup(); h.byKey = {}; vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}>{el}</NextIntlClientProvider>);

const A = '11111111-1111-4111-8111-111111111111';
const G1 = '22222222-2222-4222-8222-222222222222';
const G2 = '33333333-3333-4333-8333-333333333333';
const roster = [
  { id: A, name: 'Avi Test', status: 'active', groupId: G1 },
  { id: 'gone', name: 'Gone Test', status: 'removed', groupId: G1 },
];
const groups = { groups: [{ id: G2, name: 'SUB 2:35' }, { id: G1, name: 'SUB 2:30' }] };
const summary = (over: Partial<MoveSummary['watch']> = {}, rest: Partial<MoveSummary> = {}): MoveSummary => ({
  from: { id: G1, name: 'SUB 2:30', lane: 1 }, to: { id: G2, name: 'SUB 2:35', lane: 2 }, fromDate: '2026-11-28',
  watch: { paceVariantChanges: true, onWatchDays: [0, 2], resendDays: [2], leftDays: [], missingDays: [], reason: 'resend', summaryHe: '', ...over },
  cancelsPending: null, notifiesRunner: true, ...rest,
});
const seed = () => { h.byKey['/api/athletes'] = { data: { athletes: roster, syncKnown: true } }; h.byKey['/api/groups'] = { data: groups }; };

describe('pack-move-view', () => {
  it('request body: reason only when given', () => {
    expect(moveRequest(A, G2, true)).toEqual({ athleteId: A, toGroupId: G2, dryRun: true });
    expect(moveRequest(A, null, false, '  injury ')).toEqual({ athleteId: A, toGroupId: null, dryRun: false, reason: 'injury' });
  });
  it('watch line: days only when re-sending', () => {
    expect(watchLine(summary())).toEqual({ key: 'watch_resend', days: [2] });
    expect(watchLine(summary({ reason: 'same_variant', resendDays: [] }))).toEqual({ key: 'watch_same_variant', days: [] });
  });
  it('every watch reason has words in both locales', () => {
    for (const r of ['no_plan', 'flat_plan', 'nothing_on_watch', 'same_variant', 'same_workouts', 'personal_week', 'resend', 'not_updated', 'left', 'missing', 'unknown']) {
      expect((he as unknown as Record<string, Record<string, string>>).staffPackMove[`watch_${r}`]).toBeTruthy();
      expect((en as unknown as Record<string, Record<string, string>>).staffPackMove[`watch_${r}`]).toBeTruthy();
    }
  });
  it('errors', () => {
    expect(moveErrorKey(409, { error: 'migration-326' })).toBe('migration');
    expect(moveErrorKey(409, { error: 'Already in this pack' })).toBe('already');
    expect(moveErrorKey(409, { error: 'Athlete was removed from the club' })).toBe('removed');
    expect(moveErrorKey(403, { error: 'read-only while viewing as' })).toBe('viewingAs');
    expect(moveErrorKey(403, { error: 'Staff access required' })).toBe('staffOnly');
    expect(moveErrorKey(500, null)).toBe('failed');
  });
  it('removed runners are not offered', () => {
    expect(movableRunners(roster, '').map((a) => a.id)).toEqual([A]);
    expect(movableRunners(roster, 'avi').map((a) => a.id)).toEqual([A]);
    expect(movableRunners(roster, 'zzz')).toEqual([]);
  });
});

describe('the page', () => {
  it('the fourth pack is offered by its name; a pack of test accounts only is not', () => {
    seed();
    h.byKey['/api/groups'] = { data: { groups: [{ id: G2, name: 'דבוקה 4' }, { id: 'zz', name: 'Review Demo', testOnly: true }] } };
    const { container } = render(<PackMovePage />);
    fireEvent.click(container.querySelector('[data-runner]')!);
    expect(container.textContent).toContain('דבוקה 4');
    expect(container.textContent).not.toContain('Review Demo');
  });

  it('refused (403): staff-only notice, no roster', () => {
    h.byKey['/api/athletes'] = { error: Object.assign(new Error('403'), { status: 403 }) };
    const { container } = render(<PackMovePage />);
    expect(container.textContent).toContain('לצוות המועדון בלבד');
    expect(container.querySelector('[data-runner]')).toBeNull();
  });

  it('dry run first: the summary is shown before the confirm button exists, then the same body moves', async () => {
    seed();
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body)); bodies.push(b);
      return new Response(JSON.stringify({ dryRun: b.dryRun, moved: !b.dryRun, ...summary({}, { cancelsPending: { groupId: G1, name: 'SUB 2:30', from: '2026-11-29' } }) }), { status: 200 });
    }));
    const { container, getByRole, queryByRole, findByTestId } = render(<PackMovePage />);
    fireEvent.click(container.querySelector(`[data-runner="${A}"]`)!);
    // The current pack is not offered as a target.
    const targets = [...container.querySelectorAll('[role="radiogroup"] [role="radio"]')].map((b) => b.textContent);
    expect(targets).toEqual(['דבוקה 2', 'בלי דבוקה']);
    expect(queryByRole('button', { name: 'כן, להעביר' })).toBeNull();
    fireEvent.click(getByRole('radio', { name: 'דבוקה 2' }));
    fireEvent.click(getByRole('button', { name: 'מה ישתנה? (בלי להעביר)' }));
    const box = await findByTestId('move-summary');
    expect(box.textContent).toContain('מדבוקה 1 לדבוקה 2');
    expect(box.textContent).toContain('החל מהיום (28.11)');
    expect(box.textContent).toContain('יישלחו מחדש לשעון: יום שלישי');
    expect(box.textContent).toContain('המעבר שתוכנן לשבת (דבוקה 1) יבוטל');
    expect(box.textContent).toContain('הרץ יקבל התראה');
    expect(bodies).toEqual([{ athleteId: A, toGroupId: G2, dryRun: true }]);
    fireEvent.click(getByRole('button', { name: 'כן, להעביר' }));
    await waitFor(() => expect(getByRole('status').textContent).toContain('המעבר של Avi Test לדבוקה 2 בוצע'));
    expect(bodies[1]).toEqual({ athleteId: A, toGroupId: G2, dryRun: false });
  });

  it('cancel after the preview sends nothing more', async () => {
    seed();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(summary({ reason: 'no_plan', resendDays: [] }, { notifiesRunner: false, to: { id: null, name: null, lane: null } })), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { container, getByRole, findByTestId, queryByTestId } = render(<PackMovePage />);
    fireEvent.click(container.querySelector(`[data-runner="${A}"]`)!);
    fireEvent.click(getByRole('radio', { name: 'בלי דבוקה' }));
    fireEvent.click(getByRole('button', { name: 'מה ישתנה? (בלי להעביר)' }));
    const box = await findByTestId('move-summary');
    expect(box.textContent).toContain('לא נשלחת התראה');
    expect(box.querySelector('[data-watch="no_plan"]')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'ביטול' }));
    expect(queryByTestId('move-summary')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a refused dry run says why and offers no confirm', async () => {
    seed();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'migration-326' }), { status: 409 })));
    const { container, getByRole, findByRole, queryByRole } = render(<PackMovePage />);
    fireEvent.click(container.querySelector(`[data-runner="${A}"]`)!);
    fireEvent.click(getByRole('radio', { name: 'דבוקה 2' }));
    fireEvent.click(getByRole('button', { name: 'מה ישתנה? (בלי להעביר)' }));
    expect((await findByRole('alert')).textContent).toContain('מיגרציה 326');
    expect(queryByRole('button', { name: 'כן, להעביר' })).toBeNull();
  });

  it('?athlete= opens with the runner picked', async () => {
    seed();
    window.history.replaceState(null, '', `/dashboard/staff/pack-move?athlete=${A}`);
    const { findByText } = render(<PackMovePage />);
    expect(await findByText('Avi Test')).toBeTruthy();
  });
});

describe('who may use it', () => {
  it('behind the staff gate and in the כלי צוות hub', () => {
    expect(isStaffOnlyPath('/dashboard/staff/pack-move')).toBe(true);
    expect(mayOpenStaffPage({ role: 'athlete', roles: ['athlete'] }, '/dashboard/staff/pack-move')).toBe(false);
    expect(MANAGE_GROUPS.find((g) => g.key === 'staff')?.items.map((i) => i.href)).toContain('/dashboard/staff/pack-move');
  });

  it('the route refuses a plain member through the real staff gate, before any read', async () => {
    vi.resetModules();
    vi.doMock('@/lib/auth-session', () => ({
      requireSession: async () => ({ ok: true, user: { email: 'm@x.test', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 'm1', role: 'athlete', roles: ['athlete'], isCoreRunner: false } }),
      authError: () => new Response('no', { status: 401 }),
    }));
    vi.doMock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
    const from = vi.fn(); const rpc = vi.fn();
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from, rpc }) }));
    const { POST } = await import('@/app/api/admin/pack-move/route');
    const res = await POST(new Request('http://x/api/admin/pack-move', { method: 'POST', headers: { authorization: 'Bearer member' }, body: JSON.stringify({ athleteId: A, toGroupId: G2 }) }));
    expect(res.status).toBe(403);
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    vi.doUnmock('@/lib/auth-session'); vi.doUnmock('@/lib/maintenance'); vi.doUnmock('@/lib/supabase/server');
  }, 120_000);   // imports the real route modules; slow on a loaded machine
});
