// @vitest-environment happy-dom
/**
 * Task 253 — ניהול ← כלי צוות ← הודעות מתוזמנות over #267's composer API and the dry-run
 * send (#253a's POST /api/admin/scheduled-composer/preview). Pins: the draft → body mapping,
 * the list and editor, that "בדיקת שליחה" posts to /preview and shows counts only, and the
 * staff gate. The route itself is pinned in scheduledComposerPreview.test.ts.
 */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { composerErrorKey, draftBody, emptyDraft, repeatKey, toggleDay, whenParts } from '@/lib/scheduled-composer/view';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';
import { MANAGE_GROUPS } from '@/lib/admin/manage-groups';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }> }));
vi.mock('@/lib/api', () => ({
  REQUEST_TIMEOUT_MS: 1000,
  useApi: (k: string | null) => ({ mutate: async () => undefined, ...((k && h.byKey[k]) || {}) }),
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
// The phone preview's flag (T-16) reads /api/features/me; off here, so the fetch log stays the composer's.
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const { default: ScheduledPage } = await import('@/app/(app)/dashboard/staff/scheduled/page');
afterEach(() => { cleanup(); h.byKey = {}; vi.unstubAllGlobals(); });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

const G = '22222222-2222-4222-8222-222222222222';
const item = { id: '11111111-1111-4111-8111-111111111111', kind: 'message', titleHe: 'ריצת בוקר', bodyHe: null, pollOptionsHe: null, audienceType: 'all', audienceId: null,
  sendTime: '07:00', repeatDays: [0, 1, 2, 3, 4], onceDate: null, importance: 'normal', push: true, enabled: true, nextRunAt: '2026-11-29T05:00:00.000Z' };

describe('composer view', () => {
  it('a message carries no poll options; a repeating one no date; all/academy no id', () => {
    const d = { ...emptyDraft('2026-11-28'), titleHe: 'x', repeatDays: [1], audienceType: 'academy' as const, audienceId: G };
    expect(draftBody(d)).toMatchObject({ pollOptionsHe: null, onceDate: null, audienceId: null, repeatDays: [1] });
    const poll = { ...emptyDraft('2026-11-28'), kind: 'poll' as const, titleHe: 'q', pollOptionsHe: [' כן ', '', 'לא'], audienceType: 'group' as const, audienceId: G };
    expect(draftBody(poll)).toMatchObject({ pollOptionsHe: ['כן', 'לא'], onceDate: '2026-11-28', audienceId: G });
  });
  it('repeat keys and day toggles', () => {
    expect([[], [0, 1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4], [5, 6], [1, 3]].map(repeatKey)).toEqual(['repeat_never', 'repeat_daily', 'repeat_weekdays', 'repeat_weekend', null]);
    expect(toggleDay([3, 1], 2)).toEqual([1, 2, 3]);
    expect(toggleDay([1, 2], 1)).toEqual([2]);
  });
  it('errors', () => {
    expect(composerErrorKey(409, null)).toBe('migration');
    expect(composerErrorKey(400, { error: 'That time has already gone by' })).toBe('past');
    expect(composerErrorKey(403, { error: 'read-only while viewing as' })).toBe('viewingAs');
    expect(composerErrorKey(403, { error: 'Not authorized.' })).toBe('notAllowed');
  });
  it('Israel wall time for an instant, across the DST change', () => {
    expect(whenParts('2026-11-29T05:00:00.000Z')).toEqual({ dow: 0, date: '29.11', time: '07:00' });
    expect(whenParts('2026-07-05T04:00:00.000Z')).toEqual({ dow: 0, date: '5.7', time: '07:00' });
  });
});

describe('the page', () => {
  it('lists items with time, repeat and next run', () => {
    h.byKey['/api/admin/scheduled-composer'] = { data: { items: [item] } };
    const text = render(<ScheduledPage />).container.textContent ?? '';
    expect(text).toContain('07:00');
    expect(text).toContain('ימי חול');
    expect(text).toContain('הבא: ראשון 29.11 · 07:00');
  });

  it('table missing (409) is named, not an empty list', () => {
    h.byKey['/api/admin/scheduled-composer'] = { error: Object.assign(new Error('409'), { status: 409 }) };
    expect(render(<ScheduledPage />).container.textContent).toContain('מיגרציה 327');
  });

  it('test send posts the draft to /preview and shows counts; save posts to the list', async () => {
    h.byKey['/api/admin/scheduled-composer'] = { data: { items: [] } };
    const calls: Array<[string, string, unknown]> = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      calls.push([u, String(init.method), init.body ? JSON.parse(String(init.body)) : null]);
      if (u.endsWith('/preview')) return new Response(JSON.stringify({ dryRun: true, sent: 0, nextRuns: ['2026-11-29T05:00:00.000Z'], audience: 24, pushDevices: 19, push: true }), { status: 200 });
      return new Response(JSON.stringify({ item }), { status: 201 });
    }));
    const { getByRole, getByLabelText, findByTestId } = render(<ScheduledPage />);
    fireEvent.click(getByRole('button', { name: 'חדש' }));
    fireEvent.change(getByLabelText('כותרת'), { target: { value: 'ריצת בוקר' } });
    fireEvent.click(getByRole('button', { name: 'ראשון' }));
    fireEvent.click(getByRole('radio', { name: 'גבוהה' }));
    fireEvent.click(getByRole('button', { name: 'בדיקת שליחה (בלי לשלוח)' }));
    const box = await findByTestId('sc-preview');
    expect(box.textContent).toContain('24 חברי מועדון');
    expect(box.textContent).toContain('19 מכשירים יקבלו התראה');
    expect(box.textContent).toContain('ראשון 29.11 · 07:00');
    expect(box.textContent).toContain('נשלחו: 0');
    expect(calls[0]).toEqual(['/api/admin/scheduled-composer/preview', 'POST', expect.objectContaining({ titleHe: 'ריצת בוקר', repeatDays: [0], onceDate: null, importance: 'high', push: true })]);
    fireEvent.click(getByRole('button', { name: 'שמירה' }));
    await waitFor(() => expect(calls[1]?.[0]).toBe('/api/admin/scheduled-composer'));
    expect(calls[1][1]).toBe('POST');
  });

  it('a refused save says who may schedule', async () => {
    h.byKey['/api/admin/scheduled-composer'] = { data: { items: [] } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Not authorized.' }), { status: 403 })));
    const { getByRole, getByLabelText, findByRole } = render(<ScheduledPage />);
    fireEvent.click(getByRole('button', { name: 'חדש' }));
    fireEvent.change(getByLabelText('כותרת'), { target: { value: 'x' } });
    fireEvent.click(getByRole('button', { name: 'שמירה' }));
    expect((await findByRole('alert')).textContent).toContain('רק מנהלים ומאשרים');
  });
});

describe('the connection drops', () => {
  const setup = () => {
    const s = { items: [item] as object[], reads: true, lands: true, posts: 0 };
    h.byKey['/api/admin/scheduled-composer'] = { data: { items: [item] } };
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      if (init.method === 'POST') { s.posts += 1; if (s.lands) s.items = [...s.items, { ...item, ...JSON.parse(String(init.body)), id: 'new' }]; }
      if (init.method || !s.reads) throw new TypeError('offline');
      return Response.json({ items: s.items });
    }));
    const ui = render(<ScheduledPage />);
    const save = () => fireEvent.click(ui.getByRole('button', { name: 'שמירה' }));
    const write = () => {
      fireEvent.click(ui.getByRole('button', { name: 'חדש' }));
      fireEvent.change(ui.getByLabelText('כותרת'), { target: { value: 'ריצת בוקר' } });
      for (const day of ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי']) fireEvent.click(ui.getByRole('button', { name: day }));
      save();
    };
    return { s, ui, save, write };
  };
  it('a new one that was saved: the editor closes, sent once', async () => {
    const { s, ui, write } = setup(); write();
    await waitFor(() => expect(ui.queryByRole('button', { name: 'שמירה' })).toBeNull());
    expect(s.posts).toBe(1);
  });
  it('not read: said, the button is back, and the next press finds it', async () => {
    const { s, ui, save, write } = setup(); s.reads = false; write();
    expect((await ui.findByRole('alert')).textContent).toBe(he.publish.noAnswer);
    s.reads = true; save();
    await waitFor(() => expect(ui.queryByRole('button', { name: 'שמירה' })).toBeNull());
    expect(s.posts).toBe(1);
  });
  it('the older one like it does not count', async () => {
    const { s, ui, save, write } = setup(); s.lands = false; write();
    expect((await ui.findByRole('alert')).textContent).toBe(he.publish.noAnswer);
    save();
    await waitFor(() => expect(s.posts).toBe(2));
  });
  it('the test send: said, and the button is back', async () => {
    const { ui } = setup();
    fireEvent.click(ui.getByRole('button', { name: 'חדש' }));
    fireEvent.change(ui.getByLabelText('כותרת'), { target: { value: 'x' } });
    const test = ui.getByRole('button', { name: 'בדיקת שליחה (בלי לשלוח)' }) as HTMLButtonElement;
    fireEvent.click(test);
    expect((await ui.findByRole('alert')).textContent).toBe(he.staffScheduled.err_failed);
    await waitFor(() => expect(test.disabled).toBe(false));
  });
});

describe('who may open it', () => {
  it('behind the staff gate and in the כלי צוות hub', () => {
    expect(isStaffOnlyPath('/dashboard/staff/scheduled')).toBe(true);
    expect(mayOpenStaffPage({ role: 'athlete', roles: ['athlete'] }, '/dashboard/staff/scheduled')).toBe(false);
    expect(MANAGE_GROUPS.find((g) => g.key === 'staff')?.items.map((i) => i.href)).toContain('/dashboard/staff/scheduled');
  });
});
