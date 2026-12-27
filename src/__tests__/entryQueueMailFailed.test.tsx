// @vitest-environment happy-dom
// Letting somebody in when the mail did not go: the card says so, as the registrations screen does. Synthetic data only; nothing is sent.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

const DATA = {
  maintenance: false, canApprove: true, groups: [], orphanRequests: [],
  members: [{ id: 'm1', name: 'Runner One', email: 'one@example.test', removed: false, approved: false, status: 'invited', groupId: 'g1', groupName: 'Pack 1' }],
};
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({ data: k === '/api/admin/entry-queue' ? DATA : undefined, error: undefined, isLoading: false, mutate: async () => undefined }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }), usePathname: () => '/dashboard/entry-queue', useSearchParams: () => new URLSearchParams(''),
}));
const { default: Page } = await import('@/app/(app)/dashboard/entry-queue/page');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const sync = (emailed: boolean, emailReason: string | null) => ({ closedRequests: 1, emailed, emailReason });
const LINES = ['resultReleased', 'resultApproved', 'resultReleasedMailFailed', 'resultApprovedMailFailed', 'resultFailed'] as const;
const CASES: Array<[string, boolean, unknown, (typeof LINES)[number]]> = [
  ['the mail failed', false, sync(false, 'failed'), 'resultApprovedMailFailed'],
  ['no address to send to', false, sync(false, 'no-address'), 'resultApprovedMailFailed'],
  ['released too, the mail failed', true, sync(false, 'failed'), 'resultReleasedMailFailed'],
  ['the mail went', false, sync(true, null), 'resultApproved'],
  ['released, the mail went', true, sync(true, null), 'resultReleased'],
  ['already signed in: no mail was needed', false, sync(false, 'signed-in'), 'resultApproved'],
  ['nothing had to be sent', false, sync(false, null), 'resultApproved'],
  ['an answer without sync', false, null, 'resultApproved'],
];
for (const [locale, messages] of [['he', he], ['en', en]] as const) {
  it.each(CASES)(`${locale}: %s`, async (_name, released, s, line) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, released, maintenance: released, sync: s }) })));
    const t = messages.entryQueue;
    const ui = render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    fireEvent.click(ui.getByRole('button', { name: t.approveEntry }));
    await ui.findByText(t[line]);
    expect(LINES.filter((l) => ui.queryByText(t[l]))).toEqual([line]);
  });
}
