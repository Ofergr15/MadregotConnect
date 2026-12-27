// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** R126-03: a message that is not known to have been sent goes back to the box, and no answer is not called "not sent". */

const channel = {
  state: { messages: [], read: {} }, watch: async () => {}, markRead: async () => {}, stopWatching: async () => {},
  on: () => ({ unsubscribe: () => {} }),
};
const client = { channel: () => channel };
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }) }));
const token = { data: { token: 't' }, failed: false };
vi.mock('@/lib/stream/client', () => ({ useStreamTokenState: () => token, useConnectedStreamClient: () => client }));
const { AcademyThreadPanel } = await import('@/components/academy/AcademyThreadPanel');
const wrap = (node: ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
const press = (label: string) => act(async () => { fireEvent.click(button(label)!); });
let answer: () => Promise<Response>;
let sends = 0;
beforeEach(() => {
  sends = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/messages')) { sends += 1; return answer(); }
    return new Response(JSON.stringify({ athleteId: 'a1', name: 'Dana', channelId: 'c', mentorId: 'm', seat: 'trainee' }));
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const box = () => document.querySelector('textarea, input') as HTMLTextAreaElement;
const send = async () => {
  await act(async () => { render(wrap(<AcademyThreadPanel />)); });
  await act(async () => { fireEvent.change(box(), { target: { value: 'my long words' } }); });
  await act(async () => { fireEvent.click(document.querySelector(`button[aria-label="${he.threadTranscript.send}"]`)!); });
};

it.each<[string, () => Promise<Response>, string, string]>([
  ['refused', async () => new Response('{"error":"x"}', { status: 500 }), he.academyThreadPanel.sendFailed, he.publish.noAnswer],
  ['the network dropped', async () => { throw new TypeError('Load failed'); }, he.publish.noAnswer, he.academyThreadPanel.sendFailed],
  ['a gateway gave up', async () => new Response('<html>', { status: 504 }), he.publish.noAnswer, he.academyThreadPanel.sendFailed],
  ['the answer was cut', async () => new Response('', { status: 200 }), he.publish.noAnswer, he.academyThreadPanel.sendFailed],
])('%s: the text is back, with the right words, and it was sent once', async (_n, a, said, notSaid) => {
  answer = a;
  await send();
  expect(box().value).toBe('my long words');
  expect(text()).toContain(said);
  expect(text()).not.toContain(notSaid);
  expect(sends).toBe(1);
});

it('sent: the box stays empty', async () => {
  answer = async () => new Response('{"ok":true}');
  await send();
  expect(box().value).toBe('');
});

it('what was typed while it was sending is kept, after the returned text', async () => {
  let fail!: () => void;
  answer = () => new Promise((_r, no) => { fail = () => no(new TypeError('x')); });
  await send();
  await act(async () => { fireEvent.change(box(), { target: { value: 'and more' } }); });
  await act(async () => { fail(); });
  expect(box().value).toBe('my long words\nand more');
});
