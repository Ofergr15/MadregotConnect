'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Send } from 'lucide-react';
import type { Channel as StreamChannel } from 'stream-chat';
import { apiHeaders } from '@/lib/api';
import { LoadError } from '@/components/ui';
import { CHANNEL_TYPE } from '@/lib/stream/constants';
import { useConnectedStreamClient, type StreamTokenData } from '@/lib/stream/client';
import { clientMessageId, lastAtLabel, roomCandidates, threadLines, type StreamMessageLike, type ThreadLine } from '@/lib/group-chat/web';
import { renderMentionSegments } from '@/lib/feed/mentions';
import type { MentionCandidate } from '@/lib/feed/mention-input';
import { MentionTextarea } from '@/components/MentionTextarea';
import { AthleteLink } from '@/components/AthleteLink';
import { useFeatureState } from '@/lib/features/use-feature';
import { GROUP_CHAT_TEXT_MAX } from '@/lib/group-chat/logic';
import { cn } from '@/lib/utils';
import { enterSends } from '@/lib/chat/composer-enter';
import { ReactionBar } from './ReactionBar';
import { ReadAvatarRow, ReceiptButton, SentMark, WhoReadSheet } from './Receipts';
import {
  RECEIPT_EVENTS, allowedReceipts, deliveryReported, readAvatars, receiptStates, snapshotReceipts, whoRead, type MemberMapLike, type ReadMapLike,
  type ReceiptFacts,
} from '@/lib/group-chat/receipts';

/** Messages in the first page and in each earlier one. Said to Stream each time: whether there are more is worked out against it. */
const OLDER_PAGE = 30;

/**
 * One group's conversation on the web (task 245). Read live from Stream as the member; SENT through
 * POST /api/group-chat/messages, never straight to Stream, so the room is pushed (and mutes apply).
 * `renderExtra` and `composerExtra` are the seams for photo messages (task 246).
 */
export interface GroupChatThreadProps {
  tokenData: StreamTokenData;
  groupId: string;
  channelId: string;
  viewerId: string | null;
  /** Who may be shown as having read (`receipts` of POST /api/group-chat); none = one tick, nobody's name. */
  receipts?: ReceiptFacts | null;
  /** Painted inside a bubble, above its text (photo messages). */
  renderExtra?: (line: ThreadLine) => ReactNode;

  /** Before the text box (the photo button). */
  composerExtra?: ReactNode;
  /** Every time the thread changes (photo messages need their links signed). */
  onLines?: (lines: ThreadLine[]) => void;
}

export function GroupChatThread(props: GroupChatThreadProps) {
  const { tokenData, groupId, channelId, viewerId, renderExtra, composerExtra } = props;
  const { onLines, receipts: facts } = props;
  const t = useTranslations('groupChat');
  const client = useConnectedStreamClient(tokenData);
  const [lines, setLines] = useState<ThreadLine[] | null>(null);
  const [room, setRoom] = useState<MentionCandidate[]>([]);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendFail, setSendFail] = useState(false);
  // Task 249: the composer's @-autocomplete over the room's members, behind chat_mentions.
  const mentions = useFeatureState('chat_mentions') === true;
  // Task 304: emoji reactions, behind chat_reactions (the route enforces it too).
  const reactions = useFeatureState('chat_reactions') === true;
  // 15.12: WhatsApp-style ✓ / ✓✓ / blue ✓✓, the who-read sheet and read avatars, behind chat_receipts_web.
  const receiptsOn = useFeatureState('chat_receipts_web') === true;
  const [receiptState, setReceiptState] = useState<{ read: ReadMapLike; members: MemberMapLike }>({ read: {}, members: {} });
  const [infoFor, setInfoFor] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const channel = useRef<StreamChannel | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Stream opens a room on its newest messages; the ones before them are asked for a page at a time.
  const [hasOlder, setHasOlder] = useState(false);
  const [older, setOlder] = useState<'idle' | 'reading' | 'failed'>('idle');

  const sync = useCallback((ch: StreamChannel) => {
    setLines(threadLines((ch.state.messages ?? []) as unknown as StreamMessageLike[], viewerId));
    setRoom(roomCandidates(ch.state.members as Parameters<typeof roomCandidates>[0]));
    setReceiptState(snapshotReceipts(ch.state));
    setHasOlder(ch.state.messagePagination?.hasPrev === true);
  }, [viewerId]);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    setFailed(false);
    setOlder('idle');
    const ch = client.channel(CHANNEL_TYPE, channelId);
    channel.current = ch;
    ch.watch({ messages: { limit: OLDER_PAGE } })
      .then(() => {
        if (cancelled) return;
        sync(ch);
        ch.markRead().catch(() => { /* a stale read marker is not worth an error */ });
      })
      .catch((e: unknown) => { console.error('group chat watch', e); if (!cancelled) setFailed(true); });
    const onEvent = () => { if (!cancelled) { sync(ch); ch.markRead().catch(() => undefined); } };
    const subs = ['message.new', 'message.updated', 'message.deleted', 'reaction.new', 'reaction.updated', 'reaction.deleted'].map((ev) => ch.on(ev as 'message.new', onEvent));
    // Reads and deliveries only repaint: marking read again here would answer our own message.read forever.
    const onReceipt = () => { if (!cancelled) sync(ch); };
    if (receiptsOn) subs.push(...RECEIPT_EVENTS.map((ev) => ch.on(ev as 'message.read', onReceipt)));
    return () => {
      cancelled = true;
      if (channel.current === ch) channel.current = null;
      subs.forEach((s) => s.unsubscribe());
      ch.stopWatching().catch(() => { /* unmounting anyway */ });
    };
  }, [client, channelId, sync, receiptsOn, attempt]);

  const readOlder = async () => {
    const ch = channel.current;
    const first = ch?.state.messages?.[0]?.id;
    if (!ch || !first || older === 'reading') return;
    const top = list.current?.firstElementChild;
    setOlder('reading');
    try {
      await ch.query({ messages: { limit: OLDER_PAGE, id_lt: first } });
      if (channel.current !== ch) return;
      sync(ch);
      setOlder('idle');
      // The message that was at the top stays in view, with the older ones above it.
      requestAnimationFrame(() => top?.scrollIntoView?.({ block: 'start' }));
    } catch (e) {
      console.error('group chat older', e);
      if (channel.current === ch) setOlder('failed');
    }
  };

  // Down to a new last message only: older ones are added above, and the reader stays there.
  const lastId = lines?.length ? lines[lines.length - 1].id : null;
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [lastId]);
  useEffect(() => { if (lines) onLines?.(lines); }, [lines, onLines]);

  const allowed = useMemo(() => (receiptsOn ? allowedReceipts(receiptState, facts, viewerId) : null), [receiptsOn, receiptState, facts, viewerId]);
  const receiptCtx = useMemo(() => ({ viewerId, read: allowed?.read, members: allowed?.members }), [viewerId, allowed]);
  const ticks = useMemo(() => (allowed && lines ? receiptStates(lines, receiptCtx) : null), [allowed, lines, receiptCtx]);
  const avatars = useMemo(() => (allowed && lines ? readAvatars(lines, receiptCtx) : null), [allowed, lines, receiptCtx]);
  const infoLine = infoFor ? lines?.find((l) => l.id === infoFor) : undefined;

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setSendFail(false);
    try {
      const res = await fetch('/api/group-chat/messages', {
        method: 'POST', headers: await apiHeaders(true),
        body: JSON.stringify({ groupId, text: body, id: clientMessageId() }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setText('');
    } catch (e) {
      console.error('group chat send', e);
      setSendFail(true); // the text stays in the box
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {failed && <LoadError onRetry={() => setAttempt((n) => n + 1)} className="py-6" />}
      {!lines && !failed && <p className="py-6 text-center text-ink-400">{t('loading')}</p>}
      {lines && !lines.length && !hasOlder && <p className="py-6 text-center text-ink-400">{t('noMessages')}</p>}
      {/* Also over a page with nothing to show (all of it deleted): there may be messages before it. */}
      {hasOlder && lines && (
        <div className="text-center">
          <button type="button" onClick={() => void readOlder()} disabled={older === 'reading'} aria-busy={older === 'reading' || undefined}
            className="min-h-[44px] rounded-full bg-card px-5 text-[14px] font-bold text-brand disabled:opacity-60">
            {older === 'reading' ? t('loading') : t('older')}
          </button>
          {older === 'failed' && <p role="alert" className="mt-1 text-[13px] font-bold text-accent-red-ink">{t('olderFail')}</p>}
        </div>
      )}
      <ol ref={list} className="flex flex-col gap-2">
        {lines?.map((l) => (l.system ? (
          <li key={l.id} className="py-1 text-center text-[13px] text-ink-400"><bdi>{l.text}</bdi></li>
        ) : (
          <li key={l.id} className={cn('flex flex-col', l.mine ? 'items-end' : 'items-start')}>
            <div className={cn('max-w-[80%] rounded-2xl px-3.5 py-2', l.mine ? 'bg-brand text-white' : 'bg-card text-ink-900')}>
              {!l.mine && <b dir="auto" className="block text-[12px] font-bold text-orange">{l.authorName}</b>}
              {renderExtra?.(l)}
              {l.text && (
                <p dir="auto" className="whitespace-pre-wrap break-words text-[15px]">
                  {/* A tag reads "@Name" (a link to them), never the raw @[Name](id) token. */}
                  {renderMentionSegments(l.text).map((seg, i) => (seg.type === 'mention'
                    ? <AthleteLink key={i} athleteId={seg.athleteId} name={seg.name} className={cn('font-bold', l.mine ? 'text-white underline' : 'text-brand')}><bdi>@{seg.name}</bdi></AthleteLink>
                    : <span key={i}>{seg.content}</span>))}
                </p>
              )}
            </div>
            {reactions && <ReactionBar groupId={groupId} messageId={l.id} chips={l.reactions} mine={l.mine} />}
            <div className="flex items-center gap-1 px-1">
              <small className="text-[11px] text-ink-400">{lastAtLabel(l.at)}</small>
              {ticks?.get(l.id) && <ReceiptButton state={ticks.get(l.id)!} onOpen={() => setInfoFor(l.id)} />}
              {receiptsOn && !allowed && l.mine && <SentMark />}
            </div>
            {avatars?.get(l.id) && <ReadAvatarRow avatars={avatars.get(l.id)!} mine={l.mine} />}
          </li>
        )))}
      </ol>
      <div ref={end} />
      {allowed && infoLine && (
        <WhoReadSheet info={whoRead(infoLine, receiptCtx)} deliveryKnown={deliveryReported(allowed.read)} onClose={() => setInfoFor(null)} />
      )}
      {sendFail && <p role="alert" className="text-sm font-bold text-accent-red-ink">{t('sendFail')}</p>}
      <form className="sticky bottom-0 flex items-end gap-2 rounded-2xl bg-card p-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {composerExtra}
        <label className="sr-only" htmlFor="group-chat-text">{t('composer')}</label>
        {mentions ? (
          <MentionTextarea id="group-chat-text" rows={1} value={text} maxLength={GROUP_CHAT_TEXT_MAX} onChange={setText}
            viewerId={viewerId} candidates={room} above wrapperClassName="relative min-w-0 flex-1" placeholder={t('composer')}
            onKeyDown={(e) => { if (enterSends(e)) { e.preventDefault(); void send(); } }}
            className="min-h-[44px] w-full resize-none rounded-xl bg-page px-3 py-2.5 text-[15px] text-ink-900 outline-none" />
        ) : (
          <textarea id="group-chat-text" dir="auto" rows={1} value={text} maxLength={GROUP_CHAT_TEXT_MAX}
            onChange={(e) => setText(e.target.value)} placeholder={t('composer')}
            onKeyDown={(e) => { if (enterSends(e)) { e.preventDefault(); void send(); } }}
            className="min-h-[44px] flex-1 resize-none rounded-xl bg-page px-3 py-2.5 text-[15px] text-ink-900 outline-none" />
        )}
        <button type="submit" disabled={sending || !text.trim()} aria-label={t('send')}
          className="grid h-11 w-11 place-items-center rounded-full bg-brand text-white disabled:opacity-40">
          <Send className="h-5 w-5 -scale-x-100" aria-hidden />
        </button>
      </form>
    </div>
  );
}
