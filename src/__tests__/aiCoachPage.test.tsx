// @vitest-environment happy-dom
/** /dashboard/coach-chat: the 18+ tick before the first question, and withdrawing from the same page. */
import { cleanup, fireEvent, render as rtlRender, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
