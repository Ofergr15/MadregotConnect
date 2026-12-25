// @vitest-environment happy-dom
// The week screen's notification sheet: a double tap sends one, and an answer that never came is not called "failed".
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ sent: [] as Array<{ url: string; method: string }>, answer: (async () => new Response('{"sent":1}')) as (url: string) => Promise<Response> }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<object>()), Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
import { NotifSheet } from '@/components/week-setup/WeekSetup';

const w = he.weekSetup;
const WEEK = '2026-12-27';
const d = { weekStart: WEEK, workoutHour: 6, timeline: [], groups: [], days: [{ date: '2099-12-27', dayOfWeek: 0 }] } as never;
const auto = { key: 'dayBefore:2', stage: 'dayBefore', state: 'auto', title: 'T', body: 'B', defaultTitle: 'T', defaultBody: 'B', hour: 20, date: '2026-12-28', audience: 'all', teamDay: 2 } as never;
const onClose = vi.fn();
const run = async (p: Promise<unknown>) => { const x = await p; return !!x && typeof x !== 'object'; };
function Sheet({ row }: { row: never | 'new' }) {
  const t = useTranslations('weekSetup');
  return <NotifSheet row={row} d={d} t={t} lang="he" week={WEEK} approver onClose={onClose} run={run} />;
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === text)!;
const show = async (row: never | 'new') => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Sheet row={row} /></NextIntlClientProvider>); });
  if (row !== 'new') return;
  await act(async () => { fireEvent.change(document.querySelector('input')!, { target: { value: 'Synthetic' } }); });
  await act(async () => { fireEvent.change(document.querySelector('textarea')!, { target: { value: 'words' } }); });
};
const said = () => document.querySelector('[role="alert"]')?.textContent;
const count = (url: string) => h.sent.filter((x) => x.url === url).length;

beforeEach(() => {
  h.sent = []; onClose.mockClear(); h.answer = async () => new Response('{"sent":1}');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method: string }) => { h.sent.push({ url, method: init.method }); return h.answer(url); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each([['a new one, now', 'new', w.sendNow], ['a new one, later', 'new', w.schedule], ['the automatic one, now', auto, w.sendNow]] as const)('%s', (_n, row, label) => {
  it('two taps at once send one, and the button is off until the answer', async () => {
    const waiting: Array<() => void> = [];
    h.answer = () => new Promise((r) => { waiting.push(() => r(new Response('{"sent":1}'))); });
    await show(row as never);
    await act(async () => { button(label).click(); button(label).click(); });
    expect(count('/api/notifications')).toBe(1);
    expect(button(label).disabled).toBe(true);
    for (let i = 0; i < 2; i++) await act(async () => { waiting.splice(0).forEach((x) => x()); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('no answer: "check before you send again", and the sheet stays', async () => {
    h.answer = () => Promise.reject(new TypeError('offline'));
    await show(row as never);
    await act(async () => { button(label).click(); });
    expect(said()).toBe(he.publish.noAnswer);
    expect(onClose).not.toHaveBeenCalled();
    expect(count('/api/week-setup/override')).toBe(0);
  });
});

it('it went and the automatic one could not be turned off: that is said, not "failed"', async () => {
  h.answer = async (url) => (url === '/api/notifications' ? new Response('{"sent":1}') : new Response('{"error":"x"}', { status: 500 }));
  await show(auto);
  await act(async () => { button(w.sendNow).click(); });
  expect(said()).toBe(w.sentAutoStays);
  expect(onClose).not.toHaveBeenCalled();
});
