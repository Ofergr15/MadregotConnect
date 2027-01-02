// @vitest-environment happy-dom
// The search box of "מחכים להיכנס": whoever was let in already is found too, and the people of the other tracks are listed
// with them, nobody twice. Synthetic data only.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ search: {} as { data?: unknown; status?: number }, asked: [] as string[] }));
const member = (id: string, name: string, approved: boolean) => ({ id, name, email: `${id}@example.test`, removed: false, approved, groupName: null, setupMissing: [], createdAt: '2026-12-01T08:00:00Z' });
const queue = { maintenance: false, canApprove: true, canRemove: true, groups: [], orphanRequests: [], members: [member('m1', 'Wait Demo', false), member('m2', 'Inside Demo', true)] };
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => {
    return { data: k === '/api/admin/entry-queue' ? queue : undefined, error: undefined, isLoading: false, mutate: vi.fn() };
  },
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }), usePathname: () => '/dashboard/entry-queue', useSearchParams: () => new URLSearchParams('at=mine'),
}));
const { default: Page } = await import('@/app/(app)/dashboard/entry-queue/page');

const hit = (o: object) => ({ refs: [], step: null, since: null, email: null, phone: null, athleteId: null, track: 'club', tracks: ['club'], state: 'in', ...o });
const scope = { club: true, academy: true, u21: true };
const type = (v: string) => {
  const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  fireEvent.change(ui.getByLabelText(he.entryQueue.searchPlaceholder), { target: { value: v } });
  return ui;
};
beforeEach(() => {
  h.asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    h.asked.push(`${init.method} ${url} ${init.body}`);
    return { ok: !h.search.status, status: h.search.status ?? 200, json: async () => h.search.data };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('finds somebody already let in, and the other tracks, nobody twice', async () => {
  h.search = { data: { total: 2, scope, hits: [
    hit({ ref: 'athlete:m2', name: 'Inside Demo', athleteId: 'm2' }),
    hit({ ref: 'academy:c1', refs: ['academy:c1'], name: 'Academy Demo', track: 'academy', tracks: ['academy'], state: 'step', step: 'characterization', phone: '050-0000000' }),
  ] } };
  const ui = type('demo');
  await waitFor(() => expect(ui.queryByText('Academy Demo')).not.toBeNull());
  expect(ui.getAllByText('Inside Demo')).toHaveLength(1);
  expect(ui.getByText(he.signupSearch.step_characterization)).toBeTruthy();
  expect(ui.getByLabelText(he.signupSearch.call.replace('{name}', 'Academy Demo')).getAttribute('href')).toBe('tel:0500000000');
  // The page also reads the U21 list when it opens (an admin's); typing asks the search once.
  expect(h.asked.filter((a) => !a.includes('/api/u21/contact/requests?status=open'))).toEqual(['POST /api/admin/signup-search {"q":"demo"}']);
});

it('nobody at all, or a search that is not theirs: the screen says that nothing matches', async () => {
  for (const search of [{ data: { total: 0, scope, hits: [] } }, { status: 403 }]) {
    h.search = search;
    const ui = type('zzz');
    await waitFor(() => expect(ui.queryByText(he.entryQueue.noMatches)).not.toBeNull());
    cleanup();
  }
});

it('not read is not "nobody"', async () => {
  h.search = { status: 503 };
  const ui = type('zzz');
  await waitFor(() => expect(h.asked).toHaveLength(1));
  await waitFor(() => expect(ui.queryByText(he.loadError.retry)).not.toBeNull());
  expect(ui.queryByText(he.entryQueue.noMatches)).toBeNull();
});
