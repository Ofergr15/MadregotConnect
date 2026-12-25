// @vitest-environment happy-dom
// The people page's own restore button: whoever went back to waiting is not "back in the club".
// The list still has them as approved (it was read before that changed): only then is the button there for them.
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const person = (over: object) => ({ today: '2026-12-25', people: [{
  id: 'm1', name: 'Runner One', role: 'runner', groupId: 'g1', groupName: 'Pack 1', status: 'removed', approved: true, source: null,
  lastRunDay: null, lastSeenAt: null, pushDevices: 0, joinedAt: null, setupMissing: [], ...over,
}] });
const removed = person({}), invited = person({ status: 'invited', approved: false }), active = person({ status: 'active' });
const h = vi.hoisted(() => ({ list: null as unknown, next: null as unknown, tell: new Set<() => void>() }));
const show = (list: unknown) => { h.list = list; h.tell.forEach((f) => f()); };
const mutate = async () => { if (h.next) show(h.next); };
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => {
    const list = useSyncExternalStore((f) => { h.tell.add(f); return () => h.tell.delete(f); }, () => h.list);
    return { data: k === '/api/admin/people' ? list : undefined, error: undefined, isLoading: false, mutate };
  },
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/dashboard/people', useSearchParams: () => new URLSearchParams() }));
const { default: Page } = await import('@/app/(app)/dashboard/people/page');
const waits = he.entryQueue.restoreWaiting.replace('{name}', 'Runner One');
const BACK = '✓ חזרה למועדון';
const text = () => document.body.textContent!;
const press = (label: string) => fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes(label))!);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const restore = async (waiting: boolean, next: unknown) => {
  h.list = removed; h.next = next;
  const sent = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, status: 200, json: async () => ({ ok: true, removed: false, waiting }) }));
  vi.stubGlobal('fetch', sent);
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  press('Runner');
  press('להחזיר למועדון');
  await waitFor(() => expect(text()).toContain(waiting ? waits : BACK));
  expect(JSON.parse(String(sent.mock.calls[0][1]?.body))).toEqual({ athleteId: 'm1', action: 'restore' });
};

it('back to waiting: said, before the new list and after it, and gone once they are approved', async () => {
  await restore(true, null);
  expect(text()).not.toContain(BACK);
  act(() => show(invited));
  expect(text()).toContain(waits);
  act(() => show(active));
  expect(text()).not.toContain(waits);
  expect(text()).not.toContain(BACK);
});

it('back in the club: as before', async () => {
  await restore(false, null);
  expect(text()).not.toContain(waits);
});
