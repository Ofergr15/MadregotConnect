// @vitest-environment happy-dom
// The athletes page: a roster that was not read is said, never "no athletes, invite the first"; without the packs no move is offered.
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { APPROVE_FIRST } from '@/lib/admin/entry-queue';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, retried: [] as string[], opts: {} as Record<string, unknown> }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null, o?: unknown) => {
    if (k) h.opts[k] = o;
    const r = (k && h.byKey[k]) || {};
    return { data: undefined, error: undefined, ...r, isLoading: !!k && !('data' in r) && !('error' in r), mutate: async () => { h.retried.push(k!); } };
  },
}));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { default: Page } = await import('@/app/(app)/dashboard/athletes/page');
const FAILED = { error: new Error('500') };
const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const text = () => document.body.textContent!;
const buttons = () => Array.from(document.querySelectorAll('button, [role="button"]'));
const click = async (label: string) => { await act(async () => { fireEvent.click(buttons().find((b) => b.textContent!.includes(label))!); }); };
const retry = () => click(he.loadError.retry);
beforeEach(() => { h.byKey = {}; h.retried = []; h.opts = {}; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const t = he.athletes;
const A = { id: 'a1', name: 'Runner One', email: 'one@example.test', groupName: 'Pack 1', groupId: 'g1', status: 'active', lastSynced: null, createdAt: '2026-01-01' };
it('not read: said with a retry, no zeros and no invitation', async () => {
  h.byKey['/api/athletes'] = FAILED;
  await show(<Page />);
  expect(text()).toContain(he.loadError.title);
  for (const s of [t.noAthletes, t.inviteFirst, t.inviteAthlete, t.total]) expect(text()).not.toContain(s);
  await retry();
  expect(h.retried).toEqual(['/api/athletes']);
});
it('a failed refresh keeps the roster that was read', async () => {
  h.byKey['/api/athletes'] = { data: { athletes: [A] }, ...FAILED };
  await show(<Page />);
  expect(text()).toContain('Runner One');
  expect(text()).not.toContain(he.loadError.title);
});
it('the packs were not read: the move says so and offers nothing to move to', async () => {
  h.byKey['/api/athletes'] = { data: { athletes: [A] } }; h.byKey['/api/groups'] = FAILED;
  await show(<Page />);
  await click('Runner One'); await click(t.moveToGroup);
  expect(text()).toContain(he.loadError.title);
  expect(text()).not.toContain(he.packSwitch.noPackYet);
  await retry();
  expect(h.retried).toEqual(['/api/groups']);
});
it('read and empty stays "no athletes"', async () => {
  h.byKey['/api/athletes'] = { data: { athletes: [] } };
  await show(<Page />);
  expect(text()).toContain(t.noAthletes);
});
it('activating somebody who was never approved says to approve them first; any other failure stays "not saved"', async () => {
  expect(t.approveFirst).toBe(APPROVE_FIRST);
  h.byKey['/api/athletes'] = { data: { athletes: [{ ...A, status: 'paused' }] } };
  const answers = [{ error: APPROVE_FIRST, code: 'approve_first' }, { error: 'x' }];
  const sent = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: false, status: 409, json: async () => answers.shift() }));
  vi.stubGlobal('fetch', sent);
  await show(<Page />);
  await click('Runner One'); await click(t.reactivate);
  expect(JSON.parse(String(sent.mock.calls[0][1]?.body))).toEqual({ id: 'a1', status: 'active' });
  expect(text()).toContain(t.approveFirst);
  expect(text()).not.toContain(he.manageMembersSheets.saveFailed);
  await click(t.reactivate);
  expect(text()).not.toContain(t.approveFirst);
  expect(text()).toContain(he.manageMembersSheets.saveFailed);
});

it.each([['not_allowed', t.stravaNotAllowed], ['save_failed', t.stravaNotConnected]])('back from Strava, refused (%s): said on the page', async (reason, words) => {
  h.byKey['/api/athletes'] = { data: { athletes: [A] } };
  window.history.replaceState(null, '', `/dashboard/athletes?strava=error&reason=${reason}`);
  await show(<Page />);
  expect(text()).toContain(words);
  expect(window.location.search).toBe('');
});
it('back from Strava, connected: nothing is refused', async () => {
  h.byKey['/api/athletes'] = { data: { athletes: [A] } };
  window.history.replaceState(null, '', '/dashboard/athletes?strava=connected');
  await show(<Page />);
  expect(text()).not.toContain(t.stravaNotConnected);
  window.history.replaceState(null, '', '/');
});
