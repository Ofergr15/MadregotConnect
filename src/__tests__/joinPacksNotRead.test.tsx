// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { JoinFlow } from '@/components/join/JoinFlow';

/** The sign-up's last step when the packs were not read: said, with a way to read them again, and what was typed stays. */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
const w = he.join.flow;
let packs: () => Promise<Response>;
beforeEach(() => {
  // Every sign-up here is a fresh one: the form keeps a draft and its step for the tab.
  sessionStorage.clear();
  window.history.replaceState(null, '');
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', vi.fn((u: string) => (String(u).includes('/api/public/groups') ? packs() : Promise.resolve(Response.json({ features: {} })))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const tap = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const send = () => screen.getByRole<HTMLButtonElement>('button', { name: w.send });
const toPacks = async () => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><JoinFlow initialPath="club" /></NextIntlClientProvider>); });
  const f = document.querySelectorAll('input');
  await act(async () => { ['Dana', 'Levi', 'dana@example.com'].forEach((value, i) => fireEvent.change(f[i], { target: { value } })); });
  await tap(w.continue);
  await act(async () => { fireEvent.change(document.querySelector('input')!, { target: { value: '2:45:00' } }); });
  await tap(w.continue);
};

it.each([
  ['a server error', async () => Response.json({ error: 'x' }, { status: 500 })],
  ['no network', async () => { throw new TypeError('offline'); }],
  ['an empty list', async () => Response.json({ groups: [] })],
])('%s: said, nothing to send, and a retry brings the packs with one already chosen', async (_n, down) => {
  packs = down;
  await toPacks();
  expect(screen.getByRole('alert').textContent).toContain(w.packsFailed);
  expect(send().disabled).toBe(true);
  packs = async () => Response.json({ groups: [{ id: 'g1', name: 'Sub 2:50', index: 0 }] });
  await tap(he.loadError.retry);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(send().disabled).toBe(false);
  expect(document.body.textContent).toContain('dana@example.com');
  expect(document.querySelectorAll('button[aria-pressed="true"]')).toHaveLength(1);
});
