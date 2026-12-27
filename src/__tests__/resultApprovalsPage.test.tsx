// @vitest-environment happy-dom
/**
 * Item 135, /dashboard/result-approvals: results that would enter a club top 10, for an admin.
 * On fixtures of the contract (design/patrick/RESULT-APPROVAL-27-12.md) with the real SWR and a
 * fake network, so "the row leaves only after the server said yes" is what is really checked.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { isStaffOnlyPath } from '@/lib/auth/staff-pages';
import { daysSince, withItems, type ApprovalGroup, type ApprovalItem, type ApprovalList } from '@/components/result-approvals/view';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ Authorization: 'Bearer t' }), invalidateBearerToken: () => {} }));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/sentry/report-client-fetch', () => ({ reportClientFetchError: () => {} }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { signOut: async () => {} } }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title?: string; children: React.ReactNode }) => (open ? <div role="dialog" aria-label={title}>{children}</div> : null),
}));

const { default: Page } = await import('@/app/(app)/dashboard/result-approvals/page');

const item = (id: string, over: Partial<ApprovalItem> = {}): ApprovalItem => ({
  id, version: 1, table: 'records', bucket: '10k', seconds: 2150, places: { all: 4, sex: 3 }, previousSeconds: 2280,
  fromSegment: false, status: 'waiting', decidedAt: null, decidedBy: null, ...over,
});
const group = (key: string, items: ApprovalItem[], over: Partial<ApprovalGroup> = {}): ApprovalGroup => ({
  key, athlete: { id: 'a1', name: 'Runner One', avatarUrl: null, packIndex: 2 },
  run: { activityId: `act-${key}`, name: 'Run', startAt: '2026-12-26T06:30:00', distanceM: 10040, durationSec: 2170, source: 'garmin', deleted: false },
  items, flags: ['no_hr', 'something_new'], mayDecide: true, since: '2026-12-26T07:41:00Z', ...over,
});
const list = (groups: ApprovalGroup[], over: Partial<ApprovalList> = {}): ApprovalList => ({ waiting: groups.length, groups, nextCursor: null, ...over });
const detail = (g: ApprovalGroup) => ({
  group: g,
  evidence: { splits: [{ km: 1, sec: 214 }], avgHr: 172, maxHr: 188, gpsPoints: 1203, hasRoute: true, raceName: null, enteredBy: null, copies: [{ activityId: 'copy1', source: 'strava', seconds: 2152 }] },
  log: [{ at: '2026-12-26T07:41:00Z', by: null, action: 'waiting', seconds: 2150, note: null }],
});

type Answer = { status?: number; body?: unknown } | 'lost';
const net = { me: { role: 'admin' } as unknown, waiting: {} as Answer, decided: {} as Answer, detail: {} as Answer, decide: [] as Array<Answer | Promise<Answer>> };
let calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
const posts = () => calls.filter((c) => c.url.endsWith('/decide'));

beforeEach(() => {
  calls = [];
  net.me = { role: 'admin' };
  const g = group('g1', [item('i1')]);
  net.waiting = { body: list([g]) };
  net.decided = { body: list([], { waiting: 1 }) };
  net.detail = { body: detail(g) };
  net.decide = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a: Answer = url === '/api/auth/me' ? { body: net.me }
      : url.endsWith('/decide') ? await (net.decide.shift() ?? { status: 500 })
        : url.includes('status=waiting') ? net.waiting
          : url.includes('status=decided') ? net.decided : net.detail;
    if (a === 'lost') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (locale: 'he' | 'en' = 'he') => render(
  <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false, dedupingInterval: 0 }}>
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>
  </SWRConfig>,
);
const row = (key = 'g1') => document.querySelector(`[data-group="${key}"]`) as HTMLElement;
const openRow = async (key = 'g1') => {
  await waitFor(() => expect(row(key)).toBeTruthy());
  fireEvent.click(within(row(key)).getAllByRole('button')[0]);
  await waitFor(() => expect(row(key).textContent).toContain('172'));
};
const press = (name: string) => fireEvent.click(within(row()).getByRole('button', { name }));
const confirm = (name: string) => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const text = () => document.body.textContent ?? '';

describe('who sees it', () => {
  it('a coach is told it is for the admins, and nothing is asked for', async () => {
    net.me = { role: 'coach', roles: ['coach', 'runner'] };
    show();
    await waitFor(() => expect(text()).toContain('להנהלת המועדון'));
    expect(calls.map((c) => c.url)).toEqual(['/api/auth/me']);
  });
  it('a plain member meets the staff lock before the page', () => {
    expect(isStaffOnlyPath('/dashboard/result-approvals')).toBe(true);
  });
  it('403 from the route: no names', async () => {
    net.waiting = { status: 403 };
    show();
    await waitFor(() => expect(text()).toContain('להנהלת המועדון'));
  });
});

describe('the list', () => {
  it('switched off (404): says it is not open, not that nothing waits', async () => {
    net.waiting = { status: 404, body: { code: 'not_found' } };
    show();
    await waitFor(() => expect(text()).toContain('עדיין לא פתוח'));
    expect(text()).not.toContain('אין תוצאות');
  });
  it('a failed read is an error, never an empty list', async () => {
    net.waiting = { status: 503, body: { code: 'unavailable' } };
    show();
    await waitFor(() => expect(text()).toContain('לא הצלחנו לטעון את התוצאות'));
    expect(text()).not.toContain('אין תוצאות');
  });
  it('empty', async () => {
    net.waiting = { body: list([]) };
    show();
    await waitFor(() => expect(text()).toContain('אין תוצאות שממתינות לאישור'));
  });
  it('one run, two distances: one row with time, place, previous time and only the flags we know', async () => {
    net.waiting = { body: list([group('g1', [item('i1'), item('i2', { bucket: '5k', seconds: 1050, places: { all: 9, sex: null }, previousSeconds: null })])]) };
    show();
    await waitFor(() => expect(row()).toBeTruthy());
    for (const s of ['Runner One', '10 ק״מ', '35:50', 'ייכנס למקום 4', 'מקום 3 בטבלה לפי מין', '38:00', '5 ק״מ', '17:30', 'ייכנס למקום 9', 'בלי דופק', 'Garmin']) expect(row().textContent).toContain(s);
    expect(text()).not.toContain('something_new');
    expect(document.querySelectorAll('[data-group]')).toHaveLength(1);
  });
  it('English has no Hebrew left', async () => {
    show('en');
    await openRow();
    expect(text()).toContain('Would be number 4');
    expect(text()).not.toMatch(/[֐-׿]/);
  });
  it('the next page adds to the list', async () => {
    net.waiting = { body: list([group('g1', [item('i1')])], { nextCursor: 'c 1' }) };
    show();
    await waitFor(() => expect(row()).toBeTruthy());
    net.waiting = { body: list([group('g2', [item('i2')])]) };
    fireEvent.click(screen.getByRole('button', { name: 'עוד תוצאות' }));
    await waitFor(() => expect(row('g2')).toBeTruthy());
    expect(row('g1')).toBeTruthy();
    expect(calls.some((c) => c.url.includes('cursor=c+1'))).toBe(true);
  });
});

describe('one result opened', () => {
  it('shows the evidence and leads to the run page for the map', async () => {
    show();
    await openRow();
    for (const s of ['3:34', 'ממוצע 172', '1203 נקודות GPS', 'Strava', '35:52', 'נכנס להמתנה']) expect(row().textContent).toContain(s);
    expect([...row().querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/dashboard/activities/copy1', '/dashboard/activities/act-g1']);
  });
  it('a deleted run has no link', async () => {
    const g = group('g1', [item('i1')]);
    g.run!.deleted = true;
    net.waiting = { body: list([g]) };
    show();
    await openRow();
    expect(row().textContent).toContain('הריצה נמחקה');
    expect(row().querySelector('a[href="/dashboard/activities/act-g1"]')).toBeNull();
  });
  it("the admin's own result: the line and no buttons", async () => {
    net.waiting = { body: list([group('g1', [item('i1')], { mayDecide: false, flags: ['own_result'] })]) };
    show();
    await openRow();
    expect(row().textContent).toContain('זו תוצאה שלך, ולכן מנהל אחר צריך לאשר אותה');
    expect(within(row()).queryByRole('button', { name: 'אישור' })).toBeNull();
    expect(within(row()).queryByRole('button', { name: 'לא לאשר' })).toBeNull();
  });
});

describe('deciding', () => {
  it('approve: asks once, sends id and version, and the row leaves only after the 200', async () => {
    let answer!: (a: Answer) => void;
    net.decide = [new Promise<Answer>((r) => { answer = r; })];
    show();
    await openRow();
    press('אישור');
    expect(posts()).toHaveLength(0);
    confirm('אישור');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ action: 'approve', items: [{ id: 'i1', version: 1 }] });
    expect(row()).toBeTruthy();
    expect(text()).not.toContain('אושר.');
    net.waiting = { body: list([]) };
    await act(async () => answer({ body: { ok: true, items: [item('i1', { status: 'approved', version: 2 })] } }));
    await waitFor(() => expect(row()).toBeNull());
    expect(text()).toContain('אושר. הטבלה תתעדכן.');
  });
  it('a double click on the confirmation sends once', async () => {
    net.decide = [{ body: { ok: true, items: [] } }, { body: { ok: true, items: [] } }];
    show();
    await openRow();
    press('אישור');
    const yes = within(screen.getByRole('dialog')).getByRole('button', { name: 'אישור' });
    // Both taps reach the same button, before React has drawn anything in between.
    act(() => { yes.click(); yes.click(); });
    await waitFor(() => expect(text()).toContain('אושר. הטבלה תתעדכן.'));
    expect(posts()).toHaveLength(1);
  });
  it('reject carries the note', async () => {
    net.decide = [{ body: { ok: true, items: [] } }];
    show();
    await openRow();
    press('לא לאשר');
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'), { target: { value: ' GPS jump ' } });
    confirm('לא לאשר');
    await waitFor(() => expect(posts()[0]?.body).toEqual({ action: 'reject', items: [{ id: 'i1', version: 1 }], note: 'GPS jump' }));
  });
  it('one of two distances', async () => {
    const two = [item('i1'), item('i2', { bucket: '5k' })];
    net.waiting = { body: list([group('g1', two)]) };
    net.decide = [{ body: { ok: true, items: [] } }];
    show();
    await openRow();
    fireEvent.click(within(row()).getByRole('checkbox', { name: 'לכלול את 5 ק״מ' }));
    press('אישור');
    net.waiting = { body: list([group('g1', [item('i1', { status: 'approved' }), two[1]])]) };
    confirm('אישור');
    await waitFor(() => expect(posts()[0]?.body?.items).toEqual([{ id: 'i1', version: 1 }]));
    await waitFor(() => expect(row().querySelector('[data-item="i1"]')?.textContent).toContain('אושר'));
    expect(row()).toBeTruthy();
  });
  it('409: reads the list again and says so', async () => {
    net.decide = [{ status: 409, body: { code: 'changed', items: [item('i1', { version: 2, seconds: 2140 })] } }];
    show();
    await openRow();
    press('אישור');
    net.waiting = { body: list([group('g1', [item('i1', { version: 2, seconds: 2140 })])]) };
    confirm('אישור');
    await waitFor(() => expect(text()).toContain('התוצאה השתנתה או שכבר טופלה. זה המצב העדכני.'));
    expect(row().textContent).toContain('35:40');
    expect(text()).not.toContain('אושר.');
  });
  it('409 and the list cannot be read: does not claim this is the latest', async () => {
    net.decide = [{ status: 409, body: { code: 'changed', items: [] } }];
    show();
    await openRow();
    press('אישור');
    net.waiting = { status: 503 };
    confirm('אישור');
    await waitFor(() => expect(text()).toContain('לא הצלחנו לטעון את המצב העדכני'));
    expect(text()).not.toContain('זה המצב העדכני');
  });
  it.each([
    ['503', { status: 503, body: { code: 'unavailable' } } as Answer, 'ההחלטה לא נשמרה. אפשר לנסות שוב.'],
    ['a lost connection', 'lost' as Answer, 'לא ברור אם ההחלטה נשמרה'],
    ['200 without a yes', { body: {} } as Answer, 'לא ברור אם ההחלטה נשמרה'],
    ['own_result', { status: 403, body: { code: 'own_result' } } as Answer, 'מנהל אחר צריך לאשר אותה'],
  ])('%s: the row stays, no success, and it can be tried again', async (_n, answer, words) => {
    net.decide = [answer, { body: { ok: true, items: [] } }];
    show();
    await openRow();
    press('אישור');
    confirm('אישור');
    await waitFor(() => expect(within(row()).getByRole('alert').textContent).toContain(words));
    expect(text()).not.toContain('אושר.');
    press('אישור');
    confirm('אישור');
    await waitFor(() => expect(posts()).toHaveLength(2));
  });
  it('handled: who decided, and it can be opened again', async () => {
    net.decided = { body: list([group('g1', [item('i1', { status: 'rejected', decidedAt: '2026-12-26T10:00:00Z', decidedBy: { id: 'x', name: 'Admin Two' } })])]) };
    net.decide = [{ body: { ok: true, items: [] } }];
    show();
    await waitFor(() => expect(row()).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'טופלו' }));
    await waitFor(() => expect(row()?.textContent).toContain('Admin Two'));
    expect(row().textContent).toContain('לא אושר');
    expect(row().textContent).not.toContain('ייכנס למקום');
    await openRow();
    press('לפתוח מחדש');
    confirm('לפתוח מחדש');
    await waitFor(() => expect(posts()[0]?.body).toEqual({ action: 'reopen', items: [{ id: 'i1', version: 1 }] }));
  });
});

describe('view', () => {
  it('a group stays while one of its distances still waits', () => {
    const l = list([group('g1', [item('i1'), item('i2')])]);
    const one = withItems(l, 'waiting', [item('i1', { status: 'approved' })]);
    expect(one.groups).toHaveLength(1);
    expect(withItems(one, 'waiting', [item('i2', { status: 'rejected' })])).toMatchObject({ groups: [], waiting: 0 });
  });
  it('counts days on Israel\'s calendar', () => {
    expect(daysSince('2026-12-26T21:59:00Z', new Date('2026-12-26T22:01:00Z'))).toBe(1);
    expect(daysSince(null)).toBeNull();
  });
});
