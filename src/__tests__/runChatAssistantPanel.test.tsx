// @vitest-environment happy-dom
// Run chat: the assistant's switch on the web. The real panel and the real "@" list; Stream's components are stubs.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { StreamChat } from 'stream-chat';
import he from '../../messages/he.json';
import { resetAiLockForTests } from '@/lib/run-chat/ai-lock';

const h = vi.hoisted(() => ({ on: false, client: null as unknown }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => k === 'run_chat_ai' && h.on }));
vi.mock('@/lib/stream/client', () => ({ buildI18n: () => ({}), formatMessageTime: () => '', useConnectedStreamClient: () => h.client }));
vi.mock('stream-chat-react', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  return { Chat: Pass, Channel: Pass, Window: Pass, WithComponents: Pass, Thread: () => null, MessageList: () => null, MessageComposer: () => <div data-testid="composer" />, useChannelStateContext: () => ({ messages: [] }) };
});
vi.mock('@/components/run-chat/PlanEditPrompt', () => ({ PlanEditPromptProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>, RunChatMessageActions: () => null }));
vi.mock('@/components/run-chat/RunChatAttachment', () => ({ RunChatAttachment: () => null }));
vi.mock('@/components/run-chat/RunChatContentEditable', () => ({ RunChatContentEditable: () => null }));
vi.mock('@/components/run-chat/RunChatMessage', () => ({ RunChatMessageUI: () => null }));
const { ConnectedRunChat } = await import('@/components/run-chat/RunChatPanel');

const request = vi.fn(async () => new Response('{}', { status: 200 }));
let channel: ReturnType<StreamChat['channel']>;
let stop: () => void;

const open = async () => {
  const view = render(
    <NextIntlClientProvider locale="he" messages={he}>
      <ConnectedRunChat tokenData={{ apiKey: 'k', userId: 'me', token: 't', userName: 'Me' }} supabaseToken="s"
        chat={{ id: 'chat-1', activity_id: 'act-1', athlete_id: 'me', coach_id: 'coach-1', stream_channel_id: null, planned_text: null, planned_workout: null }}
        activity={{ id: 'act-1', activity_name: 'Run', start_time: '2026-12-01T06:00:00Z', distance: 5000, laps: null }} coach={{ id: 'coach-1', name: 'Coach' }} />
    </NextIntlClientProvider>,
  );
  await act(async () => {});
  return view;
};
const type = async (text: string) => {
  await act(async () => { channel.getClient().dispatchEvent({ type: 'message.new', cid: channel.cid, message: { id: 'm1', text, user: { id: 'me' } } } as never); });
};
/** Who the "@" list offers for what was typed. */
const offered = async () => {
  await channel.messageComposer.textComposer.handleChange({ text: '@', selection: { start: 1, end: 1 } });
  const source = channel.messageComposer.textComposer.suggestions!.searchSource;
  await vi.waitFor(() => expect(source.items).toBeTruthy());
  return source.items!.map((i) => i.id);
};

beforeEach(() => {
  resetAiLockForTests();
  h.on = false;
  request.mockClear();
  vi.stubGlobal('fetch', request);
  const client = new StreamChat('k');
  client.userID = 'me';
  client.user = { id: 'me' } as never;
  channel = client.channel('messaging', 'run-act-1');
  channel.initialized = true;
  channel.watch = (async () => ({})) as never;
  channel.stopWatching = (async () => ({})) as never;
  for (const [id, name] of [['me', 'Me'], ['coach-1', 'Coach'], ['aicoach', 'מאמן AI']]) channel.state.members[id] = { user_id: id, user: { id, name } } as never;
  stop = channel.messageComposer.registerSubscriptions();   // as Stream's own composer does
  h.client = client;
});
afterEach(() => { stop(); cleanup(); vi.unstubAllGlobals(); });
const button = (label: string) => document.querySelector(`[aria-label="${label}"]`);

describe('Run chat: assistant switch, on the web', () => {
  it('off: no button; the chat and the coach button are there', async () => {
    const { getByTestId } = await open();
    expect(getByTestId('composer')).toBeTruthy();
    expect(button(he.runChat.tagCoach)).toBeTruthy();
    expect(button(he.runChat.aiAsk)).toBeNull();
  });

  it('off: a typed @aicoach is a plain message', async () => {
    const said = vi.spyOn(console, 'error');
    await open();
    await type('@aicoach how was it');
    expect(request).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
  });

  it('off: the "@" list offers people only', async () => {
    await open();
    expect(await offered()).toEqual(['coach-1']);
  });

  it('on: the button, the "@" list and the call, as before', async () => {
    h.on = true;
    await open();
    expect(button(he.runChat.aiAsk)).toBeTruthy();
    expect(await offered()).toEqual(expect.arrayContaining(['coach-1', 'aicoach']));
    await type('@aicoach how was it');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('/api/run-chat/chat-1/ai', expect.objectContaining({ method: 'POST', body: JSON.stringify({ messageId: 'm1' }) }));
  });
});
