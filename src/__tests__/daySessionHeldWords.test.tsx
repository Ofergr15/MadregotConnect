// @vitest-environment happy-dom
/** Item 142 on the one-day session's screens: what is said before the save, after it and after the send to the watches. Synthetic data only. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const DATE = '2030-01-15';
const h = vi.hoisted(() => ({ read: {} as Record<string, unknown>, sent: [] as string[], answer: {} as object }));
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({ mutate: async () => {}, data: k?.startsWith('/api/day-session?date=') ? h.read
    : k?.startsWith('/api/day-session/watch?') ? { sentAt: null, runners: [], noWatch: [] }
      : k?.startsWith('/api/athletes?') ? { athletes: ['r1', 'r2'].map((id) => ({ id, name: `Runner ${id}`, status: 'active', hasGarmin: true })) }
        : k?.startsWith('/api/groups?') ? { groups: [] } : undefined }),
  apiHeaders: async () => ({}),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { default: Page } = await import('@/app/(app)/dashboard/day-session/page');
const t = he.daySession, WAITS = he.publish.watchMessageWaits, LOST = he.publish.watchMessageLost;

const read = (o: object = {}, more: object = {}) => { h.read = { setup: true, session: {
  id: 's1', date: DATE, startTime: '19:00', place: '', title: '', quickText: '6x1000', description: null, quality: false, nutrition: [], publishedAt: 'T0', notify: true, notifiedAt: null, updatedAt: 'T1', late: null, byName: null,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }], ...o,
}, ...more }; };
const ui = () => { const r = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>); return { ...r, text: () => r.baseElement.textContent ?? '' }; };
const second = (r: ReturnType<typeof ui>) => fireEvent.click(r.getByText(t.toNutrition));
const button = (r: ReturnType<typeof ui>, s: string) => r.getAllByRole('button').filter((b) => b.textContent?.includes(s)).at(-1)!;

beforeEach(() => {
  h.sent = []; h.answer = {}; router.push.mockClear(); read();
  window.history.replaceState(null, '', `/dashboard/day-session?date=${DATE}`);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { h.sent.push(url); return { ok: true, status: 200, json: async () => h.answer }; }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('under "tell everybody", before the save', () => {
  it.each([
    ['the gate off', {}, {}, t.notifyEveryone], ['it needs an approval', {}, { messageApproval: 'needed' }, WAITS], ['not read: nothing is promised', {}, { messageApproval: 'unread' }, null],
    ['told, and it waits', { notifiedAt: 'T2' }, { messageApproval: 'needed', messageWaits: true }, WAITS], ['told', { notifiedAt: 'T2' }, { messageApproval: 'needed' }, t.notifyAlreadySent],
    ['refused, or no answer', {}, { messageApproval: 'needed', messageNotSent: true }, t.notMarked],
  ])('%s', (_n, o, more, says) => {
    read(o, more); const r = ui(); second(r);
    for (const line of [t.notifyEveryone, WAITS, t.notifyAlreadySent, t.notMarked]) expect(r.text().includes(line)).toBe(line === says);
  });
});

describe('after the save', () => {
  const save = async (answer: object) => { h.answer = answer; const r = ui(); second(r); await act(async () => { fireEvent.click(button(r, `${t.publish} · `)); }); await waitFor(() => expect(h.sent).toHaveLength(1)); return r; };
  it('it waits: said, and the screen stays', async () => {
    const r = await save({ session: null, notified: false, messageWaits: true, messageApproval: 'needed' });
    expect(r.getByRole('status').textContent).toBe(`${t.published}. ${WAITS}`);
    expect(router.push).not.toHaveBeenCalled();
  });
  it('it was lost: said, with "publish again"', async () => {
    const r = await save({ session: null, notified: false, messageLost: true, messageApproval: 'needed' });
    expect(r.getByRole('status').textContent).toBe(t.notMarked);
    expect(router.push).not.toHaveBeenCalled();
  });
  it('the gate off: on to the feed, as before', async () => {
    const r = await save({ session: null, notified: true });
    expect(router.push).toHaveBeenCalledWith('/feed');
    expect(r.text()).not.toContain(WAITS);
  });
});

it.each([['waits', { messageWaits: true }, WAITS], ['was lost', { messageLost: true }, LOST], ['the gate off', {}, null]])('after a send to the watches: it %s', async (_n, answer, says) => {
  h.answer = { queued: 2, skipped: 0, ...answer };
  const r = ui();
  fireEvent.click(button(r, t.watchSendRow));
  for (const id of ['r1', 'r2']) fireEvent.click(button(r, `Runner ${id}`));
  await act(async () => { fireEvent.click(button(r, 'לשלוח ל־2')); });
  await waitFor(() => expect(r.text()).toContain(t.watchSendMore));
  for (const line of [WAITS, LOST]) expect(r.text().includes(line)).toBe(line === says);
});
