// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** Stream opens a room on its newest messages: the ones before are asked for a page at a time, and the reader is not thrown to the end. */
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: () => false }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
const msg = (n: number) => ({ id: `m${n}`, text: `text ${n}`, user: { id: 'a', name: 'A' }, created_at: new Date(Date.UTC(2026, 11, 15, 8, n)), type: 'regular' });
const h = vi.hoisted(() => ({ handlers: {} as Record<string, () => void>, query: null as unknown as import('vitest').Mock<(...a: unknown[]) => unknown>, watch: null as unknown as import('vitest').Mock<(...a: unknown[]) => unknown> }));
const state = { messages: [] as unknown[], members: {}, read: {}, messagePagination: { hasPrev: true } };
const channel = {
  state,
  watch: (...a: unknown[]) => h.watch(...a), query: (...a: unknown[]) => h.query(...a),
  markRead: async () => ({}), stopWatching: async () => ({}),
  on: (ev: string, fn: () => void) => { h.handlers[ev] = fn; return { unsubscribe: () => {} }; },
};
const client = { channel: () => channel };
vi.mock('@/lib/stream/client', () => ({ useConnectedStreamClient: () => client }));
const { GroupChatThread } = await import('@/components/group-chat/GroupChatThread');

const w = he.groupChat;
const scrolled: Array<[string, unknown]> = [];
const shown = () => [...document.querySelectorAll('ol li')].map((l) => l.textContent!.match(/text \d/)![0]);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const show = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><GroupChatThread tokenData={{} as never} groupId="g" channelId="c" viewerId="me" /></NextIntlClientProvider>);
  await settle();
};
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, o?: unknown) { scrolled.push([this.textContent!.match(/text \d/)?.[0] ?? 'end', o]); };
  state.messages = [msg(3), msg(4)]; state.messagePagination = { hasPrev: true };
  h.watch = vi.fn<(...a: unknown[]) => unknown>(async () => ({}));
  h.query = vi.fn<(...a: unknown[]) => unknown>(async () => { state.messages = [msg(1), msg(2), ...state.messages]; state.messagePagination = { hasPrev: false }; });
});
afterEach(cleanup);

it('a tap brings the messages before the first one, keeps the reader there, and the button goes at the beginning of the room', async () => {
  await show();
  // Stream works out whether there are more against the limit it was told; with none told it says there are not.
  expect(h.watch.mock.calls).toEqual([[{ messages: { limit: 30 } }]]);
  expect(shown()).toEqual(['text 3', 'text 4']);
  scrolled.length = 0;
  fireEvent.click(screen.getByRole('button', { name: w.older }));
  await settle();
  expect(h.query.mock.calls).toEqual([[{ messages: { limit: 30, id_lt: 'm3' } }]]);
  expect(shown()).toEqual(['text 1', 'text 2', 'text 3', 'text 4']);
  expect(scrolled).toEqual([['text 3', { block: 'start' }]]);
  expect(screen.queryByRole('button', { name: w.older })).toBeNull();
});

it('a new message still brings the reader down to it', async () => {
  await show();
  scrolled.length = 0;
  state.messages = [...state.messages, msg(5)];
  await act(async () => { h.handlers['message.new'](); });
  expect(scrolled).toEqual([['end', { block: 'end' }]]);
});

it('older ones not read: said, what is on screen stays, and another tap asks again', async () => {
  const ok = h.query;
  h.query = vi.fn<(...a: unknown[]) => unknown>(async () => { throw new Error('offline'); });
  await show();
  fireEvent.click(screen.getByRole('button', { name: w.older }));
  await settle();
  expect(screen.getByRole('alert').textContent).toBe(w.olderFail);
  expect(shown()).toEqual(['text 3', 'text 4']);
  h.query = ok;
  fireEvent.click(screen.getByRole('button', { name: w.older }));
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(shown()).toHaveLength(4);
});

it('the room itself not read: a retry opens it', async () => {
  h.watch = vi.fn<(...a: unknown[]) => unknown>(async () => { throw new Error('offline'); });
  await show();
  expect(screen.getByRole('alert').textContent).toContain(he.loadError.title);
  h.watch = vi.fn<(...a: unknown[]) => unknown>(async () => ({}));
  fireEvent.click(screen.getByRole('button', { name: he.loadError.retry }));
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(shown()).toEqual(['text 3', 'text 4']);
});

it('a first page of deleted messages only: not "no messages", and the ones before are a tap away', async () => {
  state.messages = [{ ...msg(3), type: 'deleted' }, { ...msg(4), type: 'deleted' }];
  await show();
  expect(shown()).toEqual([]);
  expect(screen.queryByText(w.noMessages)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: w.older }));
  await settle();
  expect(h.query.mock.calls[0]).toEqual([{ messages: { limit: 30, id_lt: 'm3' } }]);
  expect(shown()).toEqual(['text 1', 'text 2']);
});
