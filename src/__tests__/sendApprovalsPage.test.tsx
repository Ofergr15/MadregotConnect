// @vitest-environment happy-dom
/** Item 142: the owner's page on the website. Same list and answers as the app; whoever has an older app approves here. */
import { act, cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendApprovalItem } from '@/lib/notifications/send-approval-run';
import { isStaffOnlyPath } from '@/lib/auth/staff-pages';
import { neverPersisted } from '@/lib/swr-persist';

const h = vi.hoisted(() => ({ state: {} as { data?: unknown; error?: unknown; isLoading?: boolean }, mutate: vi.fn(async () => undefined) }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ ...h.state, mutate: h.mutate }), apiHeaders: async () => ({}) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/notifications/send-approval-door', () => ({ ownerOnly: async () => ({}) }));
vi.mock('@/lib/notifications/send-approval', () => ({ readHeld: async () => { vi.setSystemTime(Date.now() + 5_000); return []; } }));
vi.mock('@/lib/plan-builder/week-told-clock', () => ({ countedNow: async (_db: unknown, rows: unknown[]) => rows }));
vi.mock('@/lib/notifications/send-approval-run', () => ({ itemsOf: (rows: unknown[]) => rows }));
const { default: Page } = await import('@/app/(app)/dashboard/staff/send-approvals/page');

const item = (o: Partial<SendApprovalItem> = {}): SendApprovalItem => ({
  id: 'i1', version: 'v1', state: 'waiting', label: 'תוכנית חדשה', title: 'התוכנית לשבוע הבא', text: 'השבוע שמתחיל ב-3.1', titleEn: null, bodyEn: null, lockScreen: null, lockScreenEn: null, dueAt: '2027-01-02T16:00:00.000Z', answerBy: '2027-01-02T16:00:00.000Z',
  audience: { total: 212, roles: [{ key: 'runner', count: 187 }, { key: 'academy', count: 18 }, { key: 'staff', count: 7 }] },
  decidedAt: null, sentAt: null, sentCount: null, asked: true, reason: null, decidedBy: null, kind: 'plan_published', countMayGrow: false, ...o,
});
const show = (items: SendApprovalItem[] | null, error?: object) => {
  h.state = { data: items ? { items } : undefined, error, isLoading: false };
  return rtlRender(<NextIntlClientProvider locale="he" messages={he}><Page /></NextIntlClientProvider>);
};
const button = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const press = async (name: RegExp) => { await act(async () => { fireEvent.click(button(name)); }); };
const answers = (status: number, body: object = {}) => { const f = vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify(body), { status })); vi.stubGlobal('fetch', f); return f; };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T15:18:00Z') }); h.mutate.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the owner’s approvals on the website', () => {
  it('is behind the staff gate, and shows the text, the time and who gets it', () => {
    expect(isStaffOnlyPath('/dashboard/staff/send-approvals')).toBe(true);
    show([item()]);
    const text = screen.getByTestId('approval').textContent!;
    for (const s of ['היום ב־18:00', 'נשארו 42 דקות', 'התוכנית לשבוע הבא', '212 אנשים', 'רצים 187', 'מתאמני אקדמיה 18', 'מאמנים וצוות 7']) expect(text).toContain(s);
  });
  it('approve and stop send the version that is on the screen', async () => {
    const f = answers(200);
    show([item()]);
    await press(/לאשר שליחה ל־212/); await press(/^לא לשלוח$/);
    expect(f.mock.calls.map(([u, i]) => [u, JSON.parse(String(i.body))])).toEqual([
      ['/api/admin/send-approvals/i1', { answer: 'approve', version: 'v1' }], ['/api/admin/send-approvals/i1', { answer: 'stop', version: 'v1' }]]);
    expect(h.mutate).toHaveBeenCalledTimes(2);
  });
  it('changed meanwhile: says so, and nothing reads as approved', async () => {
    answers(409, { error: 'changed', code: 'changed' });
    show([item()]);
    await press(/לאשר שליחה/);
    expect(screen.getByTestId('approval').textContent).toContain('ולא אושרה');
    expect(button(/לאשר את הנוסח החדש ל־212/)).toBeTruthy();
  });
  it('changed meanwhile: the words that were on the screen stay next to the new ones', async () => {
    answers(409, { error: 'changed', code: 'changed' });
    show([item({ text: 'נוסח ראשון' })]);
    h.state = { data: { items: [item({ version: 'v2', text: 'נוסח שני' })] }, isLoading: false };
    await press(/לאשר שליחה/);
    const text = screen.getByTestId('approval').textContent!;
    expect(text.indexOf('נוסח שני')).toBeGreaterThan(-1);
    expect(text.indexOf('נוסח ראשון')).toBeGreaterThan(text.indexOf('הנוסח הקודם'));
  });
  it('asked less than an hour ahead: the answer may come after the hour, and it still waits for its hour', () => {
    const late = { dueAt: '2027-01-02T15:40:00.000Z', answerBy: '2027-01-02T16:10:00.000Z' };
    show([item(late), item({ id: 'd1', ...late, state: 'approved', decidedAt: '2027-01-02T15:17:00.000Z' }), item({ id: 'i3', dueAt: '2027-01-02T15:10:00.000Z', answerBy: '2027-01-02T16:10:00.000Z' })]);
    const [waits, passed] = screen.getAllByTestId('approval').map((e) => e.textContent!);
    expect(waits).toContain('תישלח היום ב־17:40, רק אחרי אישור'); expect(waits).toContain('בלי אישור עד 18:10'); expect(waits).not.toContain('מיד');
    expect(passed).toContain('תישלח מיד אחרי האישור');
    expect(screen.getByTestId('decided').textContent).toContain('תצא היום ב־17:40'); expect(screen.getByTestId('decided').textContent).toContain('עד 17:40');
  });
  it('the number of devices is said only where it is known', () => {
    const sent = { state: 'sent' as const, sentAt: '2027-01-02T10:00:00.000Z' };
    show([item({ id: 'd1', dueAt: null, ...sent, sentCount: null }), item({ id: 'd2', dueAt: null, ...sent, sentCount: 0 }), item({ id: 'd3', ...sent, sentCount: null }), item({ id: 'd4', ...sent, reason: 'unfinished', sentCount: null })]);
    const [unknown, none, timed, cut] = screen.getAllByTestId('decided').map((e) => e.textContent!);
    expect(unknown).toContain('ברשימה היו 212 אנשים'); expect(unknown).not.toContain('מכשיר');
    expect(none).toContain('לא הגיעה לאף מכשיר');
    // Its people were picked when it was sent: the number from when it was asked is not the number it went to.
    expect(timed).toContain('נשלחה ב־12:00'); expect(timed).not.toMatch(/212|מכשיר/);
    expect(cut).toContain('לא הסתיימה'); expect(cut).not.toMatch(/מכשיר|-1/);
  });
  it('every card says that no answer means not sent, and what each button does', () => {
    show([item({ countMayGrow: true }), item({ id: 'i2', dueAt: null, answerBy: '2027-01-02T16:10:00.000Z' })]);
    const [timed, now] = screen.getAllByTestId('approval').map((e) => e.textContent!);
    for (const s of ['תישלח היום ב־18:00, רק אחרי אישור', 'בלי אישור עד 18:00 היא לא תישלח', 'לאשר שליחה ל־212', 'ההודעה תיסגר ולא תישלח']) expect(timed).toContain(s);
    for (const s of ['בלי אישור עד 18:10 היא לא תישלח', 'לאשר שליחה ל־212', 'תישלח מיד', 'ההודעה תיסגר ולא תישלח']) expect(now).toContain(s);
  });
  it.each([['no network', null], ['a server error', 503]])('%s: not "done" and not "failed"', async (_n, status) => {
    if (status) answers(status); else vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    show([item()]);
    await press(/לאשר שליחה/);
    expect(screen.getByRole('status').textContent).toContain('ייתכן שהתשובה נקלטה');
  });
  it('an old list: no approval, "stop" is open', () => {
    show([item()], { status: 500 });
    expect([button(/לאשר שליחה/).disabled, button(/^לא לשלוח$/).disabled]).toEqual([true, false]);
  });
  describe('how old the list is', () => {
    const at = '2027-01-02T14:05:00.000Z'; // 16:05 in Israel; it is 17:18 now
    const page = (o: { at?: string; error?: object }, locale: 'he' | 'en' = 'he') => {
      h.state = { data: { items: [item()], ...(o.at ? { at: o.at } : {}) }, error: o.error, isLoading: false };
      return <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}><Page /></NextIntlClientProvider>;
    };
    const says = () => screen.getByRole('alert').textContent!;
    it('opened again with the list in memory and the last read failed: the hour it was read, not of the opening', () => {
      rtlRender(page({ at, error: { status: 500 } }));
      expect(says()).toContain('לא התעדכן מאז 16:05. אי אפשר לאשר לפני רענון. אפשר עדיין לבחור לא לשלוח.');
      cleanup(); vi.setSystemTime(new Date('2027-01-02T15:40:00Z'));
      rtlRender(page({ at, error: { status: 500 } }));
      expect(says()).toContain('16:05');
      expect(button(/לאשר שליחה/).disabled).toBe(true);
    });
    it('read, then failed: the hour of the last read that worked; read again: nothing is said', () => {
      const { rerender } = rtlRender(page({ at }));
      expect(screen.queryByRole('alert')).toBeNull();
      rerender(page({ at: '2027-01-02T14:06:00.000Z' }));
      rerender(page({ at: '2027-01-02T14:06:00.000Z', error: { status: 500 } }));
      expect(says()).toContain('16:06');
      rerender(page({ at: '2027-01-02T15:18:00.000Z' }));
      expect(screen.queryByRole('alert')).toBeNull();
    });
    it.each([['he', 'הרשימה לא מעודכנת. אי אפשר לאשר לפני רענון. אפשר עדיין לבחור לא לשלוח.'], ['en', 'This list is not up to date. Refresh before approving. You can still choose not to send.']] as const)('the hour is not known (%s): said in words, with no hour', (locale, words) => {
      rtlRender(page({ error: { status: 500 } }, locale));
      expect(says()).toContain(words);
      expect(says()).not.toMatch(/\d/);
    });
    it('the server says when it read the list: from before the read', async () => {
      const { GET } = await import('@/app/api/admin/send-approvals/route');
      expect(await (await GET(new Request('http://x.test'))).json()).toEqual({ items: [], at: '2027-01-02T15:18:00.000Z' });
    });
  });
  it('not loaded never reads as empty; another account sees no message', () => {
    show(null, { status: 503 });
    expect(document.body.textContent).toContain('לא ידוע אם משהו מחכה');
    cleanup(); show(null, { status: 403 });
    expect(document.body.textContent).toContain('פתוח רק לחשבון של בעל המועדון');
    cleanup(); show([]);
    expect(document.body.textContent).toContain('אין הודעות שמחכות');
  });
  it('a count that may grow, a send with no hour, and what was decided', () => {
    show([
      item({ countMayGrow: true, audience: { total: 0, roles: [] } }), item({ id: 'i2', dueAt: null, answerBy: '2027-01-02T16:10:00.000Z' }),
      item({ id: 'd1', state: 'approved', decidedAt: '2027-01-02T15:20:00.000Z' }), item({ id: 'd2', dueAt: null, state: 'sent', sentAt: '2027-01-02T10:00:00.000Z', sentCount: 203 }), item({ id: 'd3', state: 'sending' }),
      item({ id: 'd4', state: 'stopped', decidedAt: '2027-01-02T09:40:00.000Z' }), item({ id: 'd5', state: 'expired', reason: 'no_answer' }), item({ id: 'd6', state: 'expired', reason: 'not_asked' }), item({ id: 'd7', state: 'expired', reason: 'not_read' }),
    ]);
    const [grows, now] = screen.getAllByTestId('approval').map((e) => e.textContent!);
    expect(grows).toContain('המספר יכול לגדול');
    expect(now).toContain('תישלח מיד אחרי האישור'); expect(now).toContain('18:10');
    const done = screen.getAllByTestId('decided').map((e) => e.textContent!);
    for (const [i, s] of ['תצא היום ב־18:00, ל־212', 'ברשימה היו 212 אנשים. הגיעה ל־203 מכשירים', 'אי אפשר לעצור', 'נעצרה ב־11:40', 'לא אושרה בזמן', 'לא היה אפשר לבקש אישור בזמן', 'לא נשלחה. לא היה אפשר לקרוא את ההגדרה'].entries()) expect(done[i]).toContain(s);
  });
  it('says for how many it is not known, and only then', () => {
    show([item({ id: 'k1', dueAt: null, state: 'sent', sentAt: '2027-01-02T10:00:00.000Z', sentCount: 203, notKnown: 10 }), item({ id: 'k2', dueAt: null, state: 'sent', sentAt: '2027-01-02T10:00:00.000Z', sentCount: 203 })]);
    const [cut, whole] = screen.getAllByTestId('decided').map((e) => e.textContent!);
    expect(cut).toContain('לגבי 10 אנשים לא ידוע אם ההודעה הגיעה'); expect(whole).not.toContain('לא ידוע אם ההודעה הגיעה');
  });
  it('shows every text that goes out', () => {
    show([item({ titleEn: 'The week', bodyEn: 'It starts on 3.1', lockScreen: 'יש הודעה', lockScreenEn: 'A message' })]);
    const text = screen.getByTestId('approval').textContent!;
    for (const s of ['השבוע שמתחיל', 'The week', 'It starts on 3.1', 'יש הודעה', 'A message']) expect(text).toContain(s);
  });
  it('the list moved: no approval for two seconds, on any message; "stop" is open', async () => {
    vi.useRealTimers(); vi.useFakeTimers({ now: new Date('2027-01-02T15:18:00Z') });
    const ui = () => <NextIntlClientProvider locale="he" messages={he}><Page /></NextIntlClientProvider>;
    const disabled = (n: RegExp) => screen.getAllByRole('button', { name: n }).map((b) => (b as HTMLButtonElement).disabled);
    const { rerender } = show([item(), item({ id: 'i2' }), item({ id: 'i3' })]);
    expect(disabled(/לאשר/)).toEqual([false, false, false]);
    for (const next of [[item({ id: 'i2' }), item({ id: 'i3' })], [item({ id: 'i4' }), item({ id: 'i2' }), item({ id: 'i3' })], [item({ id: 'i4', version: 'v2' }), item({ id: 'i2' }), item({ id: 'i3' })]]) {
      h.state = { data: { items: next }, isLoading: false };
      rerender(ui());
      expect(new Set(disabled(/לאשר/))).toEqual(new Set([true]));
      expect(new Set(disabled(/^לא לשלוח$/))).toEqual(new Set([false]));
      await act(async () => { vi.advanceTimersByTime(1_900); });
      expect(new Set(disabled(/לאשר/))).toEqual(new Set([true]));
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(new Set(disabled(/לאשר/))).toEqual(new Set([false]));
    }
  });
});

it('the list is never kept on the device', () => {
  expect(neverPersisted('/api/admin/send-approvals')).toBe(true);
});
