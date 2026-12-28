// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { SWRConfig } from 'swr';
import he from '../../messages/he.json';

/** Whoever covers for a coach: the chat channel is refused, so the conversation is read and written through our server. */

vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }) }));
vi.mock('@/lib/stream/client', () => ({ useStreamTokenState: () => ({ data: null, failed: false }), useConnectedStreamClient: () => null }));
const { AcademyThreadPanel } = await import('@/components/academy/AcademyThreadPanel');
const { neverPersisted } = await import('@/lib/swr-persist');

const text = () => document.body.textContent ?? '';
let read: () => Response;
let write: () => Response;
const sent: unknown[] = [];
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const thread = (messages: unknown[]) => answer({ athleteId: 'a1', name: 'N', seat: 'manager', viewerId: 'g', covering: true, coverFrom: '2027-01-09T22:00:00.000Z', coverTo: '2027-01-12', messages });
const message = { id: 'm1', authorId: 'a1', authorName: 'N', seat: 'trainee', text: 'new words', at: '2027-01-10T10:00:00.000Z' };
beforeEach(() => {
  sent.length = 0;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-11T10:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/academy/threads')) return answer({ error: 'forbidden' }, 403);
    if (String(url).includes('/threads/messages')) {
      if (init?.method !== 'POST') return read();
      sent.push(JSON.parse(String(init.body)));
      return write();
    }
    return answer({});
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const open = async () => {
  await act(async () => {
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyThreadPanel athleteId="a1" /></NextIntlClientProvider></SWRConfig>);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
const say = async (words: string) => {
  await act(async () => { fireEvent.change(document.querySelector('textarea, input')!, { target: { value: words } }); });
  await act(async () => { fireEvent.click(document.querySelector(`button[aria-label="${he.threadTranscript.send}"]`)!); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

it('nothing since the start: says where the rest is, and never that nobody wrote', async () => {
  read = () => thread([]);
  await open();
  expect(text()).toContain(he.threadTranscript.emptyCover);
  expect(text()).not.toContain(he.threadTranscript.emptyThread);
});

it('reads and answers through the server; once it is over nothing of it stays on the screen', async () => {
  read = () => thread([message]);
  write = () => answer({ ok: true });
  await open();
  expect(text()).toContain('new words');
  await say('an answer');
  expect(sent).toEqual([{ athleteId: 'a1', text: 'an answer' }]);
  read = () => answer({ error: 'forbidden' }, 403);
  write = () => answer({ error: 'forbidden' }, 403);
  await say('too late');
  expect(text()).toContain(he.academyThreadPanel.coverOver);
  expect(text()).not.toContain('new words');
});

it('left open past the last day: the messages are gone, also when the refresh fails', async () => {
  read = () => thread([message]);
  await open();
  read = () => { throw new TypeError('Failed to fetch'); };
  const look = async (iso: string) => {
    vi.setSystemTime(new Date(iso));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 20)); });
  };
  await look('2027-01-12T21:59:00Z');
  expect(text()).toContain('new words');
  await look('2027-01-12T22:00:01Z');
  expect(text()).not.toContain('new words');
  expect(text()).toContain(he.academyThreadPanel.coverOver);
});

it('somebody who covers nobody: no permission, as before', async () => {
  read = () => answer({ error: 'forbidden' }, 403);
  await open();
  expect(text()).toContain(he.academyThreadPanel.errForbidden);
});

it('somebody else\'s conversation is not saved on the device', () => {
  expect(neverPersisted('/api/academy/threads/messages?athleteId=a1')).toBe(true);
  expect(neverPersisted('/api/academy/threads/messages')).toBe(false);
});
