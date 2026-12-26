// @vitest-environment happy-dom
// The week screen's message and poll: a double tap sends one, and an answer that never came is not called "failed".
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ sent: [] as Array<{ url: string; method: string; body: any }>, answer: (async () => new Response('{"ok":true}')) as () => Promise<Response> }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<object>()), Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
import { HOUR_PASSED } from '@/lib/publish/passed-hour';
import { MessageSheet, PollSheet } from '@/components/week-setup/editors';
import { useTranslations } from 'next-intl';

const d = { weekStart: '2026-12-27', workoutHour: 6, timeline: [], groups: [] } as never;
const onClose = vi.fn();
const run = vi.fn(async (p: Promise<unknown>) => { const x = await p; return !!x && typeof x !== 'object'; });
function Both({ kind }: { kind: 'message' | 'poll' }) {
  const t = useTranslations('weekSetup');
  return kind === 'message' ? <MessageSheet open d={d} t={t} lang="he" onClose={onClose} run={run} /> : <PollSheet open poll={null} d={d} t={t} lang="he" onClose={onClose} run={run} />;
}
const w = he.weekSetup;
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === text)!;
const type = (el: Element, value: string) => act(async () => { fireEvent.change(el, { target: { value } }); });
const SHEETS = [['message', '/api/admin/publish/message', w.msgPublish], ['poll', '/api/week-setup/polls', w.pollSendNow]] as const;
const show = async (kind: 'message' | 'poll') => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Both kind={kind} /></NextIntlClientProvider>); });
  await type(document.querySelector('textarea')!, 'Synthetic words');
  if (kind === 'poll') for (const [i, x] of Array.from(document.querySelectorAll('input[maxlength="80"]')).entries()) await type(x, `option ${i}`);
};
const said = () => document.querySelector('[role="alert"]')?.textContent;

beforeEach(() => {
  h.sent = []; onClose.mockClear(); run.mockClear();
  h.answer = async () => new Response('{"ok":true}');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method: string; body: string }) => { h.sent.push({ url, method: init.method, body: JSON.parse(init.body) }); return h.answer(); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each(SHEETS)('the %s sheet', (kind, url, label) => {
  it('two taps at once send one, and the button is off until the answer', async () => {
    let answer: (r: Response) => void = () => {};
    h.answer = () => new Promise((r) => { answer = r; });
    await show(kind);
    const b = button(label);
    await act(async () => { b.click(); b.click(); });
    expect(h.sent.map((x) => x.url)).toEqual([url]);
    expect(button(label).disabled).toBe(true);
    await act(async () => { answer(new Response('{"ok":true}')); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(said()).toBeUndefined();
  });
  it.each([
    ['nothing came back', () => Promise.reject(new TypeError('offline'))],
    ['a gateway gave up', async () => new Response('<html>', { status: 504 })],
    ['a 200 cut in the middle', async () => new Response('')],
  ])('%s: "check before you send again", the sheet stays, and it can be asked again', async (_n, answer) => {
    h.answer = answer;
    await show(kind);
    await act(async () => { button(label).click(); });
    expect(said()).toBe(he.publish.noAnswer);
    expect(onClose).not.toHaveBeenCalled();
    h.answer = async () => new Response('{"ok":true}');
    await act(async () => { button(label).click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('its hour has passed: said in words, and the sheet stays', async () => {
    h.answer = async () => Response.json({ ...HOUR_PASSED }, { status: 409 });
    await show(kind);
    await act(async () => { button(label).click(); });
    expect(said()).toBe(HOUR_PASSED.error);
    expect(onClose).not.toHaveBeenCalled();
  });
  it('the server does not know either: its own words. A plain refusal is still "failed"', async () => {
    h.answer = async () => new Response(JSON.stringify({ code: 'x_unsure', error: 'not known' }), { status: 409 });
    await show(kind);
    await act(async () => { button(label).click(); });
    expect(said()).toBe('not known');
    h.answer = async () => new Response('{"error":"failed"}', { status: 500 });
    await act(async () => { button(label).click(); });
    expect(said()).toBe(w.failed);
  });
});

it('a poll asked for again keeps its id; with other words it is another poll', async () => {
  h.answer = () => Promise.reject(new TypeError('offline'));
  await show('poll');
  const tap = () => act(async () => { button(w.pollSendNow).click(); });
  await tap(); await tap();
  await type(document.querySelector('textarea')!, 'Other words');
  await tap();
  const ids = h.sent.map((x) => x.body.poll.id);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});
