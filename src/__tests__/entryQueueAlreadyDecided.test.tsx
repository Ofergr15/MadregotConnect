// @vitest-environment happy-dom
/**
 * R125-08: two staff members decide on the same applicant. The second one's answer is still ok,
 * with `alreadyHandled` naming the FIRST decision, and the card said what the second one had tapped:
 * "approved" for somebody turned down, and the other way round. Synthetic data only.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ mutate: vi.fn(async () => undefined), mail: undefined as boolean | undefined }));
const DATA = {
  maintenance: false, canApprove: true, members: [], groups: [{ id: 'g1', name: 'Pack 1' }],
  orphanRequests: [{ id: 'r1', email: 'a@example.com', groupId: 'g1', createdAt: '2030-01-01T10:00:00Z', fullName: 'Applicant One' }],
};
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({ data: k === '/api/admin/entry-queue' ? DATA : k === '/api/features/public' && h.mail !== undefined ? { features: { signup_rejection_mail: h.mail } } : undefined, error: undefined, isLoading: false, mutate: h.mutate }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }), usePathname: () => '/dashboard/entry-queue', useSearchParams: () => new URLSearchParams(''),
}));
const { default: Page } = await import('@/app/(app)/dashboard/entry-queue/page');
const t = he.entryQueue;

const decide = async (tap: string, answer: unknown, ok = true, reasons: string[] = []) => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => answer })));
  const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  fireEvent.click(ui.getByRole('button', { name: tap }));
  if (tap === t.orphanReject) {
    expect(fetch).not.toHaveBeenCalled();
    for (const r of reasons) fireEvent.click(await ui.findByRole('button', { name: r }));
    fireEvent.click(await ui.findByRole('button', { name: he.rejectRequest.confirm }));
  }
  const shown = await waitFor(() => {
    const text = [t.orphanApproved, he.people.actApproved, t.orphanRejected, t.resultFailed].filter((x) => ui.queryByText(x, { selector: 'p' }));
    expect(text).toHaveLength(1);
    return text[0];
  });
  return shown;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the card says what was decided, not what was tapped', () => {
  it('approve, after somebody else turned the request down', async () => {
    expect(await decide(t.orphanApprove, { ok: true, alreadyHandled: 'rejected' })).toBe(t.orphanRejected);
  });
  it('decline, after somebody else approved', async () => {
    expect(await decide(t.orphanReject, { ok: true, alreadyHandled: 'approved' })).toBe(he.people.actApproved);
  });
  it('a decline sends the reason that was chosen, and none when none was', async () => {
    const body = () => JSON.parse(String((vi.mocked(fetch).mock.calls[0] as unknown as [string, RequestInit])[1].body));
    const no = { ok: true, status: 'rejected' };
    await decide(t.orphanReject, no, true, [he.rejectRequest.duplicate]);
    expect(body()).toEqual({ id: 'r1', action: 'reject', reasonCode: 'duplicate' });
    cleanup();
    await decide(t.orphanReject, no);
    expect(body()).toEqual({ id: 'r1', action: 'reject' });
    cleanup();
    await decide(t.orphanReject, no, true, [he.rejectRequest.other]);
    expect(body()).toEqual({ id: 'r1', action: 'reject', reasonCode: 'other' });
    cleanup(); // the same one twice = none
    await decide(t.orphanReject, no, true, [he.rejectRequest.spam, he.rejectRequest.spam]);
    expect(body()).toEqual({ id: 'r1', action: 'reject' });
  });
  it.each([[true, 'mailOn'], [false, 'mailOff'], [undefined, null]] as const)('the sheet says what happens about a mail (switch: %s)', async (on, line) => {
    h.mail = on;
    const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    fireEvent.click(ui.getByRole('button', { name: t.orphanReject }));
    await ui.findByRole('button', { name: he.rejectRequest.confirm });
    for (const l of ['mailOn', 'mailOff'] as const) expect(!!ui.queryByText(he.rejectRequest[l])).toBe(l === line);
    h.mail = undefined;
  });
  it('a request that is gone was neither approved nor declined', async () => {
    expect(await decide(t.orphanReject, { ok: true, alreadyHandled: 'missing' })).toBe(t.resultFailed);
  });
  it('the first decision, and a failure, read as before', async () => {
    expect(await decide(t.orphanApprove, { ok: true, status: 'approved', emailed: true })).toBe(t.orphanApproved);
    cleanup();
    expect(await decide(t.orphanReject, { ok: true, status: 'rejected' })).toBe(t.orphanRejected);
    cleanup();
    expect(await decide(t.orphanApprove, { error: 'x' }, false)).toBe(t.resultFailed);
  });
});
