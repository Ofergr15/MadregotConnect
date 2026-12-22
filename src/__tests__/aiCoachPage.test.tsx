// @vitest-environment happy-dom
/** /dashboard/coach-chat: the 18+ tick before the first question, and withdrawing from the same page. */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
const { default: Page } = await import('@/app/(app)/dashboard/coach-chat/page');

const T = en.aiCoachChat;
const chat = [{ id: '1', role: 'user', content: 'How was my week?', status: 'ok', createdAt: '2026-12-22T08:00:00Z' }];
let state: { consent: boolean; messages: typeof chat };
let calls: Array<[string, string, string | undefined]>;
beforeEach(() => {
  state = { consent: false, messages: [] };
  calls = [];
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET') return Response.json({ ...state, questionsLeft: 25, perDay: 25 });
    calls.push([method, url, init.body as string | undefined]);
    return new Response(null, { status: 204 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const open = () => rtlRender(<NextIntlClientProvider locale="en" messages={en}><Page /></NextIntlClientProvider>);

it('the button waits for the 18+ tick, and sends it', async () => {
  const r = open();
  const go = await r.findByText(T.consentAccept) as HTMLButtonElement;
  expect(go.disabled).toBe(true);
  expect(r.getByText(T.consentBody)).toBeTruthy();
  fireEvent.click(r.getByLabelText(T.consentAdult));
  expect(go.disabled).toBe(false);
  fireEvent.click(go);
  await r.findByPlaceholderText(T.placeholder);
  expect(calls).toEqual([['POST', '/api/ai-coach/consent', '{"adult":true}']]);
});

it.each([[true, '/api/ai-coach/consent?deleteChat=1'], [false, '/api/ai-coach/consent']])('withdraw (delete the chat: %s) closes the chat', async (del, url) => {
  state = { consent: true, messages: chat };
  const r = open();
  await r.findByText('How was my week?', { selector: 'p' });
  fireEvent.click(r.getByText(T.withdraw));
  expect(calls).toEqual([]);
  fireEvent.click(r.getByText(del ? T.withdrawDelete : T.withdrawKeep));
  await r.findByText(T.consentAccept);
  expect(calls).toEqual([['DELETE', url, undefined]]);
  expect(r.queryByPlaceholderText(T.placeholder)).toBeNull();
  // A kept chat can still be deleted from the notice.
  expect(!!r.queryByText(T.keptChat)).toBe(!del);
  if (del) return;
  fireEvent.click(r.getByText(T.clear));
  fireEvent.click(r.getAllByText(T.clear).at(-1)!);
  await waitFor(() => expect(r.queryByText(T.keptChat)).toBeNull());
  expect(calls.at(-1)).toEqual(['DELETE', '/api/ai-coach', undefined]);
});

it('every state sits inside ph-no-capture', async () => {
  const r = open();
  expect(r.container.firstElementChild!.className).toContain('ph-no-capture');
  await r.findByText(T.consentAccept);
  expect(r.container.children).toHaveLength(1);
  expect(r.container.firstElementChild!.className).toContain('ph-no-capture');
});

/** The routes as a script: `METHOD url` → a response, or 'offline' for no connection. */
const serve = (answers: Record<string, () => Response | 'offline'>) => {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${url}`;
    calls.push([init.method ?? 'GET', url, init.body as string | undefined]);
    const r = answers[key]?.();
    if (!r) throw new Error(`unexpected ${key}`);
    if (r === 'offline') throw new TypeError('Failed to fetch');
    return r;
  });
};
const thread = (over = {}) => () => Response.json({ consent: true, messages: chat, questionsLeft: 25, perDay: 25, ...over });
const status = (n: number, body: unknown = {}) => () => Response.json(body, { status: n });
const none = () => new Response(null, { status: 204 });

it('no questions left: the box still takes a message, and the safety answer arrives', async () => {
  const reply = { id: 'r', role: 'assistant', content: 'call 101', status: 'refused', createdAt: '2026-12-22T08:00:00Z' };
  serve({ 'GET /api/ai-coach': thread({ questionsLeft: 0 }), 'POST /api/ai-coach': status(200, { reply, questionsLeft: 0 }) });
  const r = open();
  const box = await r.findByPlaceholderText(T.placeholder) as HTMLTextAreaElement;
  expect(box.disabled).toBe(false);
  for (let i = 1; i <= 2; i++) {
    fireEvent.change(box, { target: { value: 'chest pain' } });
    fireEvent.click(r.getByLabelText(T.send));
    await waitFor(() => expect(r.getAllByText('call 101')).toHaveLength(i));
    expect(box.disabled).toBe(false);
  }
});

it('an ordinary question over the limit is refused with the reason, and the box stays open', async () => {
  serve({ 'GET /api/ai-coach': thread(), 'POST /api/ai-coach': status(429, { code: 'daily_limit' }) });
  const r = open();
  const box = await r.findByPlaceholderText(T.placeholder) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'How was my month?' } });
  fireEvent.click(r.getByLabelText(T.send));
  await r.findByText(T.errDaily);
  expect(box.disabled).toBe(false);
  expect(box.value).toBe('How was my month?');
});

it('while an answer is on its way, another message can be sent and the consent withdrawn', async () => {
  let release!: () => void;
  const slow = new Promise<void>((res) => { release = res; });
  let asked = 0;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
    if (!init.method) return thread()();
    if (init.method === 'DELETE') return none();
    asked += 1;
    if (asked === 1) { await slow; return Response.json({ code: 'consent_required' }, { status: 409 }); }
    return Response.json({ reply: { id: 'r', role: 'assistant', content: 'call 101', status: 'refused', createdAt: '2026-12-22T08:00:00Z' } });
  });
  const r = open();
  const box = await r.findByPlaceholderText(T.placeholder);
  for (const q of ['How was my month?', 'chest pain']) {
    fireEvent.change(box, { target: { value: q } });
    fireEvent.click(r.getByLabelText(T.send));
  }
  await r.findByText('call 101');
  fireEvent.click(r.getByText(T.withdraw));
  fireEvent.click(r.getByText(T.withdrawDelete));
  await r.findByText(T.consentAccept);
  release();
  await waitFor(() => expect(r.queryByText(T.keptChat)).toBeNull());
});

it.each([['no connection', () => 'offline' as const], ['a server error', status(500)]])('withdrawing with %s says so and never looks done', async (_n, bad) => {
  serve({ 'GET /api/ai-coach': thread(), 'DELETE /api/ai-coach/consent?deleteChat=1': bad });
  const r = open();
  await r.findByPlaceholderText(T.placeholder);
  fireEvent.click(r.getByText(T.withdraw));
  fireEvent.click(r.getByText(T.withdrawDelete));
  expect((await r.findByRole('alert')).textContent).toBe(T.errWithdraw);
  expect(r.getByText('How was my week?', { selector: 'p' })).toBeTruthy();
  expect(r.queryByText(T.consentAccept)).toBeNull();
});

it.each([['no connection', () => 'offline' as const], ['a server error', status(500)]])('deleting the chat with %s says so and keeps showing it', async (_n, bad) => {
  serve({ 'GET /api/ai-coach': thread(), 'DELETE /api/ai-coach': bad });
  const r = open();
  fireEvent.click(await r.findByLabelText(T.clear));
  fireEvent.click(r.getAllByText(T.clear).at(-1)!);
  expect((await r.findByRole('alert')).textContent).toBe(T.errClear);
  expect(r.getByText('How was my week?', { selector: 'p' })).toBeTruthy();
});

describe('the chat is closed', () => {
  it.each([[404, T.unavailable], [403, T.unavailable], [503, T.notSetUp]])('%i, with a consent: it can be withdrawn and the chat deleted here', async (code, text) => {
    serve({ 'GET /api/ai-coach': status(code), 'GET /api/ai-coach/consent': status(200, { consent: true, chat: true }), 'DELETE /api/ai-coach/consent?deleteChat=1': none });
    const r = open();
    await r.findByText(text);
    fireEvent.click(r.getByText(T.withdraw));
    fireEvent.click(r.getByText(T.withdrawDelete));
    expect((await r.findByRole('status')).textContent).toBe(T.deleteDone);
    expect(r.queryByText(T.withdraw)).toBeNull();
    expect(r.queryByText(T.keptChat)).toBeNull();
  });
  it('withdrawn but the chat kept: it can still be deleted after', async () => {
    serve({ 'GET /api/ai-coach': status(404), 'GET /api/ai-coach/consent': status(200, { consent: true, chat: true }), 'DELETE /api/ai-coach/consent': none, 'DELETE /api/ai-coach/consent?deleteChat=1': none });
    const r = open();
    fireEvent.click(await r.findByText(T.withdraw));
    fireEvent.click(r.getByText(T.withdrawKeep));
    expect((await r.findByRole('status')).textContent).toBe(T.withdrawDone);
    fireEvent.click(r.getByText(T.clear));
    fireEvent.click(r.getAllByText(T.clear).at(-1)!);
    await waitFor(() => expect(r.queryByText(T.keptChat)).toBeNull());
    expect(r.getByRole('status').textContent).toBe(T.deleteDone);
  });
  it('nothing of theirs here: only the message', async () => {
    serve({ 'GET /api/ai-coach': status(404), 'GET /api/ai-coach/consent': status(200, { consent: false, chat: false }) });
    const r = open();
    await r.findByText(T.unavailable);
    expect(r.queryByText(T.withdraw)).toBeNull();
    expect(r.queryByText(T.keptChat)).toBeNull();
  });
  it('no connection: an error, the way to withdraw, and a failed withdrawal says so', async () => {
    serve({ 'GET /api/ai-coach': () => 'offline', 'GET /api/ai-coach/consent': () => 'offline', 'DELETE /api/ai-coach/consent?deleteChat=1': () => 'offline' });
    const r = open();
    await r.findByText(T.errGeneric);
    fireEvent.click(r.getByText(T.withdraw));
    fireEvent.click(r.getByText(T.withdrawDelete));
    expect((await r.findByRole('alert')).textContent).toBe(T.errWithdraw);
    expect(r.queryByRole('status')).toBeNull();
    expect(r.getByText(T.withdraw)).toBeTruthy();
  });
});
