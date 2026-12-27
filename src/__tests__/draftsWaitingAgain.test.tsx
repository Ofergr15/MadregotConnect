// @vitest-environment happy-dom
// "Waiting for your approval": a draft whose last try may have gone out says so, and is sent again only as "again".
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const DRAFT = { id: 'd1', kind: 'cheers', path: '/api/admin/cheers', body: {}, byId: 'w', byName: 'W', at: '2026-12-20T10:00:00Z', title: 'go' };
let data: { drafts: object[] } = { drafts: [] };
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data, mutate: async () => {} }) }));
// The switch is not read here: what is counted is what the card sends.
let returns = false;
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => returns }));
// The sheet itself is animated in a portal; here it is plain.
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  ConfirmSheet: ({ open, title, description, confirmLabel, onConfirm, children }: { open: boolean; title: string; description?: string; confirmLabel: string; onConfirm: () => void; children?: React.ReactNode }) => (open
    ? <div role="alertdialog"><h2>{title}</h2><p>{description}</p>{children}<button onClick={onConfirm}>{confirmLabel}</button></div> : null),
}));
const { DraftsWaiting, draftWhen } = await import('@/components/content/DraftsWaiting');
const { HOUR_PASSED } = await import('@/lib/publish/passed-hour');
const t = he.draftsWaiting;
const sent = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
const draw = (over: object = {}) => {
  data = { drafts: [{ ...DRAFT, ...over }] };
  vi.stubGlobal('fetch', sent);
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><DraftsWaiting /></NextIntlClientProvider>);
};
const body = () => JSON.parse(String(sent.mock.calls[0][1].body)) as object;
afterEach(() => { returns = false; cleanup(); sent.mockClear(); vi.unstubAllGlobals(); });

it('marked: the doubt is on the card, and the button sends it as "again"', async () => {
  draw({ publishing: { at: '2026-12-20T11:00:00Z', unclear: true } });
  expect(screen.getByText(t.unclear)).toBeTruthy();
  fireEvent.click(screen.getByText(t.again));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve', again: true, now: false });
});

it('not marked: as before', async () => {
  draw();
  expect(screen.queryByText(t.unclear)).toBeNull();
  fireEvent.click(screen.getByText(t.publish));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve', now: false });
});

it('the switch on: a refusal asks for a reason and says it goes back; the reason goes with it', async () => {
  returns = true;
  draw();
  fireEvent.click(screen.getByText(t.notNow));
  expect(screen.queryByText(/תימחק/)).toBeNull();
  expect(screen.getByText(t.returnAsk.replace('{title}', 'go'))).toBeTruthy();
  fireEvent.change(screen.getByLabelText(t.reason), { target: { value: ' ארוך מדי ' } });
  fireEvent.click(screen.getAllByText(t.notNow).at(-1)!);
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'reject', reason: 'ארוך מדי' });
});

it('off, with no writer, or maybe published already: no reason is asked for, and the words are the old ones', () => {
  draw();
  fireEvent.click(screen.getByText(t.notNow));
  expect(screen.queryByLabelText(t.reason)).toBeNull();
  expect(screen.getByText(t.rejectAsk.replace('{title}', 'go'))).toBeTruthy();
  for (const over of [{ byId: null }, { publishing: { at: '2026-12-20T11:00:00Z', unclear: true } }]) {
    cleanup();
    returns = true;
    draw(over);
    fireEvent.click(screen.getByText(t.notNow));
    expect(screen.queryByLabelText(t.reason)).toBeNull();
  }
});

const MESSAGE = (scheduleAt: string | null, push = true) => ({ kind: 'messages', path: '/api/admin/publish/message', body: { text: 'go', push, scheduleAt } });
const said = (key: 'hour' | 'hourPassed', iso: string) => t[key].replace('{when}', draftWhen(iso));

it('a message for an hour that is still ahead: the hour is on the card, and it is approved with nothing asked', async () => {
  const at = new Date(Date.now() + 3_600_000).toISOString();
  draw(MESSAGE(at));
  expect(screen.getByText(said('hour', at))).toBeTruthy();
  fireEvent.click(screen.getByText(t.publish));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve', now: false });
});

it('no hour: nothing about one', () => {
  draw(MESSAGE(null));
  expect(document.body.textContent).not.toContain(t.hour.split('{')[0].trim());
});

it('its hour has passed: it asks, and only the yes sends, once, saying "now"', async () => {
  const at = new Date(Date.now() - 3_600_000).toISOString();
  draw(MESSAGE(at));
  expect(screen.getByText(said('hourPassed', at))).toBeTruthy();
  fireEvent.click(screen.getByText(t.publish));
  expect(screen.getByRole('alertdialog').textContent).toContain(t.nowAsk.replace('{title}', 'go').replace('{when}', draftWhen(at)));
  expect(sent).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(t.nowYes));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve', now: true });
});

it('passed, and maybe out already: the question says both, and the yes carries both', async () => {
  draw({ ...MESSAGE(new Date(Date.now() - 3_600_000).toISOString()), publishing: { at: '2026-12-20T11:00:00Z', unclear: true } });
  fireEvent.click(screen.getByText(t.again));
  expect(screen.getByRole('alertdialog').textContent).toContain(t.unclear);
  fireEvent.click(screen.getByText(t.nowYes));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ id: 'd1', action: 'approve', again: true, now: true });
});

it('the server says it passed and this clock does not: the same question', async () => {
  sent.mockResolvedValueOnce(Response.json({ ...HOUR_PASSED }, { status: 409 }));
  draw(MESSAGE(new Date(Date.now() + 90_000).toISOString()));
  fireEvent.click(screen.getByText(t.publish));
  await waitFor(() => expect(screen.getByRole('alertdialog')).toBeTruthy());
  expect(sent).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(t.failed)).toBeNull();
});

it.each(['schedule_passed', 'earlier_try_unsure'])('not known whether it is saved already (%s): said in the server\'s words, with no "send now"', async (code) => {
  sent.mockResolvedValueOnce(Response.json({ code, unsure: true, error: 'not clear' }, { status: 409 }));
  draw(MESSAGE(new Date(Date.now() + 90_000).toISOString()));
  fireEvent.click(screen.getByText(t.publish));
  await waitFor(() => expect(screen.getByText('not clear')).toBeTruthy());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(sent).toHaveBeenCalledTimes(1);
});
