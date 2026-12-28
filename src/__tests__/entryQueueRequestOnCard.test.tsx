// @vitest-environment happy-dom
// Somebody who had an invited row sent the form: their card carries its answers, and the decision goes through the request. Synthetic data only.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

const REQUEST = {
  id: 'r1', email: 'one@example.test', source: 'public-form', createdAt: '2026-12-20T08:00:00Z', groupId: null as string | null, fullName: 'Form Name', intake: ['Half marathon 1:40'],
  joiner: { birthDate: '2010-01-02', guardianPhone: '050-000-0001', minor: true, addressProven: true, birthDateChanged: false, replaced: false, stravaWaiting: false },
};
const MEMBER = { id: 'm1', name: 'Runner One', email: 'one@example.test', removed: false, approved: false, status: 'invited', groupId: null, groupName: null as string | null };
const DATA = { maintenance: false, canApprove: true, groups: [{ id: 'g1', name: 'Group 1' }, { id: 'g2', name: 'Group 2' }], orphanRequests: [] as unknown[], members: [] as unknown[] };
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({ data: k === '/api/admin/entry-queue' ? DATA : undefined, error: undefined, isLoading: false, mutate: async () => undefined }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }), usePathname: () => '/dashboard/entry-queue', useSearchParams: () => new URLSearchParams(''),
}));
const { default: Page } = await import('@/app/(app)/dashboard/entry-queue/page');
const calls: Array<[string, unknown]> = [];
let status = 200;
let answer: object = { ok: true };
beforeEach(() => {
  calls.length = 0; DATA.canApprove = true; DATA.orphanRequests = []; status = 200; answer = { ok: true };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
    calls.push([url, init?.body ? JSON.parse(init.body) : null]);
    return { ok: status === 200, status, json: async () => answer };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = (locale: 'he' | 'en', messages: typeof he, member: object) => {
  DATA.members = [member];
  return render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
};

for (const [locale, messages] of [['he', he], ['en', en as unknown as typeof he]] as const) {
  const t = messages.entryQueue;
  it(`${locale}: the answers are on the card, and approving waits for a pack and goes through the request`, async () => {
    const ui = show(locale, messages, { ...MEMBER, request: REQUEST });
    for (const text of ['Form Name', 'Half marathon 1:40', '050-000-0001']) expect(ui.getByText(text)).toBeTruthy();
    expect(ui.getByText((s) => s.startsWith(t.requestBirthDateMinor.split('{date}')[0]) && s.endsWith(t.requestBirthDateMinor.split('{date}')[1]))).toBeTruthy();
    expect(ui.queryByRole('button', { name: t.approveEntry })).toBeNull();
    const approve = ui.getByRole('button', { name: t.orphanApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(ui.getByRole('button', { name: 'Group 2' }));
    fireEvent.click(approve);
    await waitFor(() => expect(calls).toEqual([['/api/admin/registrations/approve', { id: 'r1', action: 'approve', groupId: 'g2', shownEmail: 'one@example.test', release: true }]]));
  });
}
it('the pack that the row already has is chosen, and it is the one that is sent', async () => {
  const ui = show('en', en as unknown as typeof he, { ...MEMBER, groupId: 'g1', groupName: 'Group 1', request: REQUEST });
  fireEvent.click(ui.getByRole('button', { name: en.entryQueue.orphanApprove }));
  await waitFor(() => expect(calls).toEqual([['/api/admin/registrations/approve', { id: 'r1', action: 'approve', groupId: 'g1', shownEmail: 'one@example.test', release: true }]]));
});
it('a card with no request, or already approved: as before', () => {
  const ui = show('en', en as unknown as typeof he, { ...MEMBER, groupId: 'g1', groupName: 'Group 1' });
  expect(ui.getByRole('button', { name: en.entryQueue.approveEntry })).toBeTruthy();
  expect(ui.queryByRole('button', { name: en.entryQueue.orphanApprove })).toBeNull();
});

const E = en.entryQueue;
const EN = en as unknown as typeof he;
const pressed = (ui: ReturnType<typeof show>) => ['Group 1', 'Group 2'].filter((n) => ui.getByRole('button', { name: n }).className.includes('bg-brand-600'));
const PACKED = { ...MEMBER, groupId: 'g1', groupName: 'Group 1' };
it('an address that was not proven: the card says so, and the pack on the row goes before the one in the form', () => {
  for (const joiner of [null, { ...REQUEST.joiner, addressProven: false }]) {
    const ui = show('en', EN, { ...PACKED, request: { ...REQUEST, groupId: 'g2', joiner } });
    expect(ui.getByText(E.requestAddressUnproven)).toBeTruthy();
    expect(pressed(ui)).toEqual(['Group 1']);
    expect(ui.getByText(E.requestOtherGroup.replace('{group}', 'Group 2'))).toBeTruthy();
    cleanup();
  }
  // No pack on the row: the one in the form.
  expect(pressed(show('en', EN, { ...MEMBER, request: { ...REQUEST, groupId: 'g2', joiner: null } }))).toEqual(['Group 2']);
});
it('a proven address: nothing is said, and the pack they asked for is chosen', () => {
  const ui = show('en', EN, { ...PACKED, request: { ...REQUEST, groupId: 'g2' } });
  expect(ui.queryByText(E.requestAddressUnproven)).toBeNull();
  expect(pressed(ui)).toEqual(['Group 2']);
  expect(ui.getByText(E.orphanRequestedGroup.replace('{group}', 'Group 2'))).toBeTruthy();
});
it('the address changed since the screen was read: both kinds of card say so', async () => {
  status = 409; answer = { error: 'request-changed' };
  const ui = show('en', EN, { ...PACKED, request: REQUEST });
  fireEvent.click(ui.getByRole('button', { name: E.orphanApprove }));
  await ui.findByText(E.requestChanged);
  cleanup(); calls.length = 0;
  DATA.orphanRequests = [{ ...REQUEST, id: 'r2', email: 'two@example.test', groupId: 'g1' }];
  const other = show('en', EN, MEMBER);
  fireEvent.click(other.getByRole('button', { name: E.orphanApprove }));
  await other.findByText(E.requestChanged);
  expect(calls).toEqual([['/api/admin/registrations/approve', { id: 'r2', action: 'approve', groupId: 'g1', shownEmail: 'two@example.test' }]]);
});
it('let through the maintenance window too: the card says it, as after the ordinary button', async () => {
  answer = { ok: true, status: 'approved', emailed: true, released: true, maintenance: true };
  const ui = show('en', EN, { ...PACKED, request: REQUEST });
  fireEvent.click(ui.getByRole('button', { name: E.orphanApprove }));
  await ui.findByText(E.resultReleased);
});
it('a form that was turned down: said on the card, beside the ordinary button', () => {
  const ui = show('en', EN, { ...PACKED, requestDeclinedAt: '2026-12-22T08:00:00Z' });
  expect(ui.getByText((s) => s.startsWith(E.requestDeclined.split('{date}')[0]))).toBeTruthy();
  expect(ui.getByRole('button', { name: E.approveEntry })).toBeTruthy();
});
