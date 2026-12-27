'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, Loader2 } from 'lucide-react';
import {
  Chat,
  Channel,
  MessageComposer,
  MessageList,
  Thread,
  Window,
  WithComponents,
  useChannelStateContext,
} from 'stream-chat-react';
import type { Channel as StreamChannel, StreamChat } from 'stream-chat';
import {
  buildI18n,
  formatMessageTime,
  type StreamTokenData,
  useConnectedStreamClient,
} from '@/lib/stream/client';
import { messageMentionsAi } from '@/lib/run-chat/ai-mention';
import { claimAiTurn, releaseAiTurn } from '@/lib/run-chat/ai-lock';
import { mentionListSetup } from '@/lib/run-chat/mention-list';
import { useFeature } from '@/lib/features/use-feature';
import { orderSeedMessagesFirst } from '@/lib/run-chat/seed-order';
import { AI_USER_ID } from '@/lib/stream/constants';
import { formatActivityDateWith } from '@/lib/utils';
import { AiMentionButton } from './AiMentionButton';
import { CoachMentionButton, type MentionableCoach } from './CoachMentionButton';
import { PlanEditPromptProvider, RunChatMessageActions } from './PlanEditPrompt';
import { RunChatSessionProvider } from './RunChatSession';
import { RunChatAttachment } from './RunChatAttachment';
import { RunChatAvatar } from './RunChatAvatar';
import { RunChatContentEditable } from './RunChatContentEditable';
import { RunChatMessageUI } from './RunChatMessage';
import { ReadMarksContext, RunChatMessageStatus } from './RunChatMessageStatus';

export interface RunChat {
  id: string;
  activity_id: string;
  athlete_id: string;
  coach_id: string | null;
  stream_channel_id: string | null;
  planned_text: string | null;
  planned_workout: unknown | null;
  clipboard_image_url?: string | null;
}

export interface RunChatActivity {
  id: string;
  activity_name: string | null;
  start_time: string;
  distance: number | null;
  laps: unknown | null;
}

const i18n = buildI18n();
const MESSAGE_ACTIONS = [
  'react',
  'reply',
  'quote',
  'edit',
  'delete',
  'copyMessageText',
  'pin',
];

/** Program card first, actual-run card second, then the conversation. */
function SeededMessageList() {
  const { messages } = useChannelStateContext();
  const ordered = useMemo(() => orderSeedMessagesFirst(messages || []), [messages]);
  return (
    <MessageList
      messages={ordered}
      messageActions={MESSAGE_ACTIONS}
      formatDate={formatMessageTime}
      showAvatar={false}
      noGroupByUser
    />
  );
}

interface ChatPanelProps {
  channel: StreamChannel;
  chat: RunChat;
  activity: RunChatActivity;
  client: StreamChat;
  supabaseToken: string;
  coach: MentionableCoach | null;
  onBack?: () => void;
  viewerLabel?: string;
  enableAiTrigger?: boolean;
  canEditPlan?: boolean;
}

function ChatPanel({
  channel,
  chat,
  activity,
  client,
  supabaseToken,
  coach,
  onBack,
  viewerLabel,
  enableAiTrigger = true,
  canEditPlan = false,
}: ChatPanelProps) {
  const t = useTranslations('runChat');
  const [aiLoading, setAiLoading] = useState(false);
  // Off (also while it loads): no button, not in the "@" list, and a typed @aicoach is a plain message.
  const aiOn = useFeature('run_chat_ai');
  const matchedWorkout = (chat.planned_workout as {
    structured?: { name?: string; partIndex?: number; partCount?: number };
  } | null)?.structured;

  const triggerAi = useCallback(
    async (messageId?: string) => {
      if (!claimAiTurn(chat.id, messageId)) return;
      setAiLoading(true);
      try {
        const response = await fetch(`/api/run-chat/${chat.id}/ai`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${supabaseToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ messageId }),
        });
        if (!response.ok) {
          console.error('AI coach request failed', messageId, await response.text());
        }
      } catch (error) {
        console.error('AI coach request error', error);
      } finally {
        releaseAiTurn(chat.id);
        setAiLoading(false);
      }
    },
    [chat.id, supabaseToken],
  );

  useEffect(() => {
    client.setMessageComposerSetupFunction(mentionListSetup(aiOn));
  }, [client, aiOn]);

  useEffect(() => {
    if (!enableAiTrigger || !aiOn) return;
    const handler = channel.on('message.new', (event) => {
      const message = event.message;
      if (!message || message.user?.id === AI_USER_ID) return;
      if (!messageMentionsAi(message)) return;
      // Whoever wrote the question asks it, not every open screen that sees it.
      if (message.user?.id !== channel.getClient().userID) return;
      // Stream often emits the local echo and the server confirm as two
      // message.new events. The lock is per chat, so the second is a no-op.
      void triggerAi(message.id);
    });
    return () => handler.unsubscribe();
  }, [channel, enableAiTrigger, aiOn, triggerAi]);

  return (
    <div className="run-chat-panel flex h-full flex-col bg-page text-ink-700" dir="rtl" lang="he">
      <div className="run-chat-header flex flex-none items-center gap-3 border-b border-page/60 bg-page px-4 py-3">
        {onBack && (
          <button
            onClick={onBack}
            className="rounded-lg p-1.5 text-ink-400 transition-colors hover:bg-page hover:text-ink-900"
            aria-label={t('back')}
          >
            <ArrowRight className="h-5 w-5" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-semibold text-ink-700">
              {activity.activity_name || t('run')}
            </p>
            <span className="inline-flex shrink-0 items-center rounded-full border border-violet-400/30 bg-violet-400/10 px-1.5 py-0.5 text-3xs font-bold uppercase tracking-wider text-violet-300">
              Beta
            </span>
            {viewerLabel && (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent-600/20 bg-accent-600/10 px-2 py-0.5 text-3xs font-medium text-accent-900"
                data-testid="demo-viewer-label"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-accent-600" />
                {viewerLabel}
              </span>
            )}
          </div>
          <p className="text-[11px] text-ink-400">
            {formatActivityDateWith(activity.start_time, 'he-IL', { weekday: 'short', day: 'numeric', month: 'short' })}
            {activity.distance ? ` · ${t('distanceKmShort', { km: (activity.distance / 1000).toFixed(1) })}` : ''}
            {matchedWorkout?.name
              ? ` · ${t('planLabel', { name: matchedWorkout.name })}${
                  matchedWorkout.partCount && matchedWorkout.partCount > 1
                    ? ` (${Math.min(matchedWorkout.partIndex ?? 1, matchedWorkout.partCount)}/${matchedWorkout.partCount})`
                    : ''
                }`
              : ''}
          </p>
        </div>
        {aiLoading && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand-600" />}
      </div>

      <div className="run-chat-shell flex min-h-0 flex-1 flex-col">
        <RunChatSessionProvider chatId={chat.id} supabaseToken={supabaseToken} ownRun={client.userID === chat.athlete_id}>
          <PlanEditPromptProvider
            chatId={chat.id}
            supabaseToken={supabaseToken}
            canEditPlan={canEditPlan}
          >
            <Chat client={client} i18nInstance={i18n} theme="str-chat__theme-dark">
              <WithComponents
                overrides={{
                  MessageUI: RunChatMessageUI,
                  MessageStatus: RunChatMessageStatus,
                  MessageActions: RunChatMessageActions,
                  Attachment: RunChatAttachment,
                  Avatar: RunChatAvatar,
                  TextareaComposer: RunChatContentEditable,
                }}
              >
                <Channel channel={channel}>
                  <Window>
                    <SeededMessageList />
                    <div className="run-chat-composer-shell flex justify-center px-3 py-2">
                      <div className="run-chat-composer-row flex w-full items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <MessageComposer />
                        </div>
                        <div className="run-chat-mention-rail flex shrink-0 items-center gap-2">
                          {coach && <CoachMentionButton channel={channel} coach={coach} />}
                          {aiOn && <AiMentionButton channel={channel} />}
                        </div>
                      </div>
                    </div>
                  </Window>
                  <Thread
                    messageActions={MESSAGE_ACTIONS}
                    additionalMessageListProps={{
                      formatDate: formatMessageTime,
                      showAvatar: false,
                      noGroupByUser: true,
                    }}
                  />
                </Channel>
              </WithComponents>
            </Chat>
          </PlanEditPromptProvider>
        </RunChatSessionProvider>
      </div>
    </div>
  );
}

interface ConnectedRunChatProps {
  tokenData: StreamTokenData;
  chat: RunChat;
  activity: RunChatActivity;
  supabaseToken: string;
  coach: MentionableCoach | null;
  onBack?: () => void;
  viewerLabel?: string;
  enableAiTrigger?: boolean;
  /** Whose "read" may be shown (`readMarks` of POST /api/run-chat). Not there = nobody's. */
  readMarks?: readonly string[];
}

const NO_MARKS: readonly string[] = [];

export function ConnectedRunChat({
  tokenData,
  chat,
  activity,
  supabaseToken,
  coach,
  onBack,
  viewerLabel,
  enableAiTrigger,
  readMarks = NO_MARKS,
}: ConnectedRunChatProps) {
  const t = useTranslations('runChat');
  const client = useConnectedStreamClient(tokenData);
  const [channel, setChannel] = useState<StreamChannel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!client) return;
    const nextChannel = client.channel('messaging', `run-${chat.activity_id}`);
    let cancelled = false;
    nextChannel
      .watch()
      .then(() => {
        if (!cancelled) setChannel(nextChannel);
      })
      .catch((watchError) => {
        if (!cancelled) setError(String(watchError));
      });
    return () => {
      cancelled = true;
      // The client may already be disconnected (leaving the run page closes it first), and
      // stream-chat THROWS then rather than rejecting — "You can't use a channel after
      // client.disconnect() was called" reached the crash log (10-23).
      try { nextChannel.stopWatching().catch(() => {}); } catch { /* already closed */ }
    };
  }, [client, chat.activity_id]);

  // Somebody who joins while the chat is open: whether their marks may be shown is asked once, for each person.
  const [marks, setMarks] = useState(readMarks);
  useEffect(() => { setMarks(readMarks); }, [readMarks]);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!channel) return;
    let cancelled = false;
    const added = channel.on('member.added', (event) => {
      const id = event.member?.user_id ?? event.user?.id;
      if (!id || id === client?.userID || marks.includes(id) || asked.current.has(id)) return;
      asked.current.add(id);
      fetch('/api/run-chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supabaseToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ activityId: chat.activity_id, readMarks: true }),
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => { if (!cancelled && Array.isArray(body?.readMarks)) setMarks(body.readMarks); })
        .catch(() => { /* not known: no mark of theirs */ });
    });
    return () => { cancelled = true; added.unsubscribe(); };
  }, [channel, client, marks, supabaseToken, chat.activity_id]);

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <p className="text-sm text-accent-red">{error}</p>
        {onBack && (
          <button onClick={onBack} className="text-sm text-brand-600 underline">
            {t('back')}
          </button>
        )}
      </div>
    );
  }

  if (!client || !channel) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-brand-600" />
      </div>
    );
  }

  return (
    <ReadMarksContext.Provider value={marks}>
    <ChatPanel
      channel={channel}
      chat={chat}
      activity={activity}
      client={client}
      supabaseToken={supabaseToken}
      coach={coach}
      onBack={onBack}
      viewerLabel={viewerLabel}
      enableAiTrigger={enableAiTrigger}
      canEditPlan={Boolean(tokenData.isStaff) || tokenData.userId === chat.athlete_id}
    />
    </ReadMarksContext.Provider>
  );
}
