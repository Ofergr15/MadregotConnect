// @vitest-environment happy-dom
// "Waiting for your approval": a draft whose last try may have gone out says so, and is sent again only as "again".
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const DRAFT = { id: 'd1', kind: 'cheers', path: '/api/admin/cheers', body: {}, byId: 'w', byName: 'W', at: '2026-12-20T10:00:00Z', title: 'go' };
let data: { drafts: object[] } = { drafts: [] };
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data, mutate: async () => {} }) }));
const { DraftsWaiting } = await import('@/components/content/DraftsWaiting');
const t = he.draftsWaiting;
const sent = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
const draw = (over: object = {}) => {
  data = { drafts: [{ ...DRAFT, ...over }] };
  vi.stubGlobal('fetch', sent);
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><DraftsWaiting /></NextIntlClientProvider>);
};
const body = () => JSON.parse(String(sent.mock.calls[0][1].body)) as object;
afterEach(() => { cleanup(); sent.mockClear(); vi.unstubAllGlobals(); });

it('marked: the doubt is on the card, and the button sends it as "again"', async () => {
  draw({ publishing: { at: '2026-12-20T11:00:00Z', unclear: true } });
  expect(screen.getByText(t.unclear)).toBeTruthy();
  fireEvent.click(screen.getByText(t.again));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve', again: true });
});

it('not marked: as before', async () => {
  draw();
  expect(screen.queryByText(t.unclear)).toBeNull();
  fireEvent.click(screen.getByText(t.publish));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve' });
});
