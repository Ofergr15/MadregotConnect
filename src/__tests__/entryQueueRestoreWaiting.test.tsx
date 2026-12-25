// @vitest-environment happy-dom
// Bringing back somebody who was never approved puts them back to waiting: the screen says that, not "back in the club".
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ removed: true, approved: false, tell: new Set<() => void>() }));
const member = (removed: boolean) => ({ id: 'm1', name: 'Runner One', email: 'one@example.test', removed, approved: false, status: removed ? 'removed' : 'invited' });
const letIn = { ...member(false), approved: true, status: 'active', groupName: null };
const reads = { true: null as unknown, false: null as unknown };
for (const removed of [true, false]) reads[`${removed}`] = { maintenance: false, canApprove: true, canRemove: true, members: [member(removed)], groups: [], orphanRequests: [] };
const approvedRead = { ...(reads.false as object), members: [letIn] };
const mutate = async () => { h.removed = false; h.tell.forEach((f) => f()); };
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => {
    const removed = useSyncExternalStore((f) => { h.tell.add(f); return () => h.tell.delete(f); }, () => (h.approved ? 'in' : h.removed));
    return { data: k === '/api/admin/entry-queue' ? (removed === 'in' ? approvedRead : reads[`${removed}`]) : undefined, error: undefined, isLoading: false, mutate };
  },
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }), usePathname: () => '/dashboard/entry-queue', useSearchParams: () => new URLSearchParams('at=removed'),
}));
const { default: Page } = await import('@/app/(app)/dashboard/entry-queue/page');
const t = he.entryQueue;
const waits = t.restoreWaiting.replace('{name}', 'Runner One');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); h.removed = true; h.approved = false; });

it.each([[true], [false]])('waiting %s', async (waiting) => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, removed: false, waiting }) })));
  const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  fireEvent.click(ui.getByRole('button', { name: t.restoreToClub }));
  await waitFor(() => expect(h.removed).toBe(false));
  await waitFor(() => expect(ui.queryByText(t.restoreToClub)).toBeNull());
  expect(!!ui.queryByText(waits)).toBe(waiting);
  // On the card itself, in the list of everybody.
  fireEvent.click(ui.getByText(t.group_all));
  await waitFor(() => expect(ui.queryByText(waiting ? waits : t.restoreDone)).not.toBeNull());
  expect(!!ui.queryByText(t.restoreDone)).toBe(!waiting);
});

it('approved after that: no line says that they wait, in the list of the removed and on the card', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, removed: false, waiting: true }) })));
  const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  fireEvent.click(ui.getByRole('button', { name: t.restoreToClub }));
  await waitFor(() => expect(ui.queryByText(waits)).not.toBeNull());
  act(() => { h.approved = true; h.tell.forEach((f) => f()); });
  expect(ui.queryByText(waits)).toBeNull();
  fireEvent.click(ui.getByText(t.group_all));
  await waitFor(() => expect(ui.queryByText('Runner One')).not.toBeNull());
  expect(ui.queryByText(waits)).toBeNull();
});
