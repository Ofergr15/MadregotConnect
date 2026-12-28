'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createOpenRetry, type OpenStep } from '@/lib/academy/open-retry';
import { ChevronRight, Loader2, MessageCircleOff } from 'lucide-react';
import { ChatAvatar } from './ChatList';
import type { Channel as StreamChannel, StreamChat } from 'stream-chat';
import { getSupabase } from '@/lib/supabase/client';
import { gotNoAnswer } from '@/lib/no-answer';
import { apiHeaders, useApi } from '@/lib/api';
import { useTranslations } from 'next-intl';
import { cn, israelToday } from '@/lib/utils';
import { useVisualViewportBox } from '@/lib/academy/visual-viewport';
import { announceReadOnly, isViewingPerson } from '@/lib/view-as-person';
import { useConnectedStreamClient, useStreamTokenState, type StreamTokenData } from '@/lib/stream/client';
// From `stream/constants`, not `stream/server`: that module holds the service-role
// client and pulling it into a client component drags the secret side of Stream into
// the browser bundle.
import { CHANNEL_TYPE } from '@/lib/stream/constants';
import { toThreadMessages, type StreamMessageLike } from '@/lib/academy/thread';
import { ThreadTranscript, type ThreadMessage, type ThreadSeat } from './ThreadTranscript';
import type { SegmentVerdict } from '@/lib/academy/segments';

// ── The three-way thread, connected ─────────────────────────────────────────
//
// Deliberately NOT stream-chat-react. The run chat uses it and should: it needs
// reactions, threads, uploads, an emoji picker and a mention autocomplete. This
// thread needs a transcript and a composer, and `ThreadTranscript` already renders
// them the way the rest of the academy looks — RTL, seat-labelled, with the weekly
// review as a card. Mounting Stream's own UI here would import a second design
// language and a second set of Hebrew translations to keep correct, to replace a
// component that already passes the audit.
//
// So Stream is used as the transport only: watch the channel, read `state.messages`,
// send text. Which is also why the same token route serves both screens.

/**
 * Why the route's own `error` is never rendered.
 *
 * `POST /api/academy/threads` answers `{ error }` in six places and every one of
 * them is English: 'forbidden', 'not found', 'athleteId required', the Postgres
 * message off a failed select, and — on an unhandled throw — `String(err)`, i.e.
 * a raw JS exception. This panel used to print that string straight into the
 * trainee's screen, so a bad minute on Stream showed an academy runner
 * "chat_unavailable" in the middle of a Hebrew page, and a server fault showed
 * them the inside of the server. The thrown message is still logged; what the
 * trainee reads is our own copy, and vague on purpose — none of those codes is
 * something they can act on.
 */

/**
 * The copy is in messages/{he,en}.json under `academyThreadPanel` (i18n sweep 7), so
 * what the panel keeps in `error` is a message key, and a `ThreadError` carries one.
 * "Known" used to mean "the message is Hebrew"; it now means "it is a ThreadError".
 */
type ThreadErrorKey = 'errNotAcademy' | 'errForbidden' | 'errFallback' | 'sendFailed' | 'noAnswer';
const THREAD_ERROR_KEY: Record<string, ThreadErrorKey> = {
  not_academy: 'errNotAcademy',
  forbidden: 'errForbidden',
};
const THREAD_ERROR_FALLBACK: ThreadErrorKey = 'errFallback';
class ThreadError extends Error {
  constructor(readonly key: ThreadErrorKey) { super(key); }
}

/** What the open-thread route hands back. */
interface OpenedThread {
  athleteId: string;
  name: string;
  channelId: string;
  mentorId: string | null;
  /** Every coach of the trainee (migration 135); absent from an older server. */
  mentorIds?: string[];
  /** The caller's own athlete id, so "mine" is by author and not by seat. */
  viewerId?: string | null;
  seat: ThreadSeat;
  /** Whether "read" may be shown here (somebody's own setting); not there = no. */
  showRead?: boolean;
}

interface PanelProps {
  /** Omit to open the signed-in trainee's own thread. */
  athleteId?: string;
  segments?: SegmentVerdict[];
  className?: string;
  /** See ThreadTranscript — `sheet` pins the composer and scrolls the transcript. */
  layout?: 'inline' | 'sheet';
  /** Staff chat screen: a header with the trainee and a back arrow (mockup academy-chat, 2). */
  onBack?: () => void;
}

export function AcademyThreadPanel(props: PanelProps) {
  // An admin viewing the app as somebody (lib/view-as-person.ts) never connects to
  // Stream: that needs a Stream token FOR the viewed person, and a client holding
  // one could send and mark read at Stream directly, past every check this app
  // has. The history is read on the server instead, and the composer is greyed.
  const [viewing] = useState(isViewingPerson);
  return viewing ? <ReadOnlyAcademyThread {...props} /> : <LiveAcademyThreadPanel {...props} />;
}

/** The transcript from GET /api/academy/threads/messages, no Stream, nothing sent. */
function ReadOnlyAcademyThread({ athleteId, segments, className, layout, onBack }: PanelProps) {
  const t = useTranslations('academyThreadPanel');
  const tv = useTranslations('viewAs');
  const { data, error } = useApi<{ messages: ThreadMessage[]; seat: ThreadSeat; viewerId: string | null }>(
    `/api/academy/threads/messages${athleteId ? `?athleteId=${encodeURIComponent(athleteId)}` : ''}`,
  );
  if (error) {
    return (
      <div className="flex items-center gap-2 py-6 text-xs text-ink-400" dir="rtl">
        <MessageCircleOff className="h-3.5 w-3.5" />
        {t(THREAD_ERROR_FALLBACK)}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-brand-600" />
      </div>
    );
  }
  const transcript = (
    <ThreadTranscript
      messages={data.messages}
      viewerSeat={data.seat}
      viewerId={data.viewerId}
      segments={segments}
      className={className}
      layout={layout}
      readOnly={{ label: tv('readOnly'), onTap: announceReadOnly }}
    />
  );
  if (!onBack) return transcript;
  return (
    <div dir="rtl">
      <button type="button" onClick={onBack} className="mb-2 -ms-2 flex min-h-[44px] items-center gap-1 px-2 text-sm text-brand-600">
        <ChevronRight className="h-4 w-4" /> {t('allChats')}
      </button>
      {transcript}
    </div>
  );
}

/**
 * A trainee whose coach is away, for the coach who covers (`coach_cover`). They never join the chat channel, so opening one is
 * refused: read and written through our server, which cuts at the start of the cover. Read again every half minute, no live updates.
 * Once the cover is over the server refuses, and nothing that was on the screen stays on it, also when the server does not answer.
 */
function CoverThread({ athleteId, segments, className, layout, onBack }: PanelProps & { athleteId: string }) {
  const t = useTranslations('academyThreadPanel');
  const tDoubt = useTranslations('publish');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const opened = useRef(false);
  const { data, error, mutate } = useApi<{ messages: ThreadMessage[]; seat: ThreadSeat; viewerId: string | null; name: string; covering?: boolean; coverTo?: string }>(
    `/api/academy/threads/messages?athleteId=${encodeURIComponent(athleteId)}`, { refreshInterval: 30_000 },
  );
  if (data?.covering) opened.current = true;
  // Past the last day it is closed by the date alone: a refresh that fails must not leave it open.
  const [today, setToday] = useState(() => israelToday());
  useEffect(() => {
    const look = () => setToday(israelToday());
    const timer = setInterval(look, 30_000);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look); };
  }, []);
  const over = !!data?.covering && !!data.coverTo && today > data.coverTo;
  const refused = over || (error as { status?: number } | undefined)?.status === 403;

  const onSend = async (text: string) => {
    setSending(true);
    setFailed(null);
    try {
      const res = await fetch('/api/academy/threads/messages', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, text }) })
        .catch((e: unknown) => { console.error('academy cover send', e); return null; });
      const payload = await res?.json().catch(() => null);
      const sent = !!res && !gotNoAnswer(res, payload) && res.ok;
      if (!sent) setFailed(!res || gotNoAnswer(res, payload) ? tDoubt('noAnswer') : t('sendFailed'));
      // Also when it was refused: the cover may be over.
      await mutate().catch(() => undefined);
      return sent;
    } finally {
      setSending(false);
    }
  };

  if (!data && !error) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-brand-600" />
      </div>
    );
  }
  if (refused || !data) {
    return (
      <div dir="rtl">
        {onBack && (
          <button type="button" onClick={onBack} className="-ms-2 flex min-h-[44px] items-center gap-1 px-2 text-sm text-brand-600">
            <ChevronRight className="h-4 w-4" /> {t('allChats')}
          </button>
        )}
        <div className="flex items-center gap-2 py-6 text-xs text-ink-400">
          <MessageCircleOff className="h-3.5 w-3.5" />
          {t(refused ? (opened.current ? 'coverOver' : 'errForbidden') : THREAD_ERROR_FALLBACK)}
        </div>
      </div>
    );
  }
  const transcript = (
    <ThreadTranscript
      messages={data.messages}
      viewerSeat={data.seat}
      viewerId={data.viewerId}
      segments={segments}
      onSend={onSend}
      sending={sending}
      error={failed}
      className={onBack ? cn(STAFF_TRANSCRIPT_CLASS, className) : className}
      layout={onBack ? 'sheet' : layout}
      sinceCover={data.covering === true}
    />
  );
  return onBack ? <StaffThreadScreen name={data.name} athleteId={athleteId} onBack={onBack}>{transcript}</StaffThreadScreen> : transcript;
}

function LiveAcademyThreadPanel({
  athleteId,
  segments,
  className,
  layout,
  onBack,
}: PanelProps) {
  const t = useTranslations('academyThreadPanel');
  const [supabaseToken, setSupabaseToken] = useState<string | null>(null);
  const [thread, setThread] = useState<OpenedThread | null>(null);
  const [error, setError] = useState<ThreadErrorKey | null>(null);
  /** Whose chat channel was refused: read through the server, for whoever covers for their coach. */
  const [refusedFor, setRefusedFor] = useState<string | null>(null);
  /** Bumped by "נסו שוב": re-reads the session, re-opens the thread, re-mints the token. */
  const [attempt, setAttempt] = useState(0);
  const token = useStreamTokenState(supabaseToken, attempt);
  const tokenData = token.data;
  const retry = useCallback(() => {
    setError(null);
    setThread(null);
    setAttempt((n) => n + 1);
  }, []);
  // One silent automatic retry before the error shows (brief 2026-11-18, 2.1).
  const autoRetry = useRef(createOpenRetry());
  const [retrying, setRetrying] = useState(false);
  /** Logs the failing step; true when an automatic retry was scheduled instead of an error. */
  const failOpen = useCallback((step: OpenStep, e?: unknown): boolean => {
    const delay = autoRetry.current.fail(step, e);
    if (delay == null) return false;
    setRetrying(true);
    setTimeout(() => { setRetrying(false); retry(); }, delay);
    return true;
  }, [retry]);
  useEffect(() => {
    if (token.failed && !retrying) failOpen('stream-token');
  }, [token.failed, retrying, failOpen]);

  useEffect(() => {
    let cancelled = false;
    // No session (or a throw reading it) used to leave the token null and the
    // spinner up forever: nothing downstream ever ran.
    getSupabase().auth.getSession()
      .then(({ data }) => {
        if (cancelled) return;
        const access = data.session?.access_token ?? null;
        setSupabaseToken(access);
        if (!access && !failOpen('session')) setError(THREAD_ERROR_FALLBACK);
      })
      .catch((e: unknown) => {
        if (!cancelled && !failOpen('session', e)) setError(THREAD_ERROR_FALLBACK);
      });
    return () => { cancelled = true; };
  }, [attempt, failOpen]);

  useEffect(() => {
    if (!supabaseToken) return;
    let cancelled = false;
    fetch('/api/academy/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseToken}` },
      body: JSON.stringify(athleteId ? { athleteId } : {}),
    })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          console.error('POST /api/academy/threads', response.status, body?.error);
          if (response.status === 403 && athleteId) {
            if (!cancelled) setRefusedFor(athleteId);
            return null;
          }
          throw new ThreadError(THREAD_ERROR_KEY[body?.code] || THREAD_ERROR_FALLBACK);
        }
        return body as OpenedThread;
      })
      .then((body) => { if (!cancelled && body) setThread(body); })
      .catch((e: unknown) => {
        // A network throw has an English message too ("Load failed", "Failed to
        // fetch") — the same defect by a different road, so nothing from the
        // exception reaches the screen either.
        if (!cancelled) {
          const known = e instanceof ThreadError && e.key !== THREAD_ERROR_FALLBACK;
          // A refusal (not academy / forbidden) won't change on a retry; anything else
          // — a 5xx, a network throw — gets the one silent retry first.
          if (!known && failOpen('open-thread', e)) return;
          if (!(e instanceof ThreadError)) console.error('academy thread', e);
          setError(e instanceof ThreadError ? e.key : THREAD_ERROR_FALLBACK);
        }
      });
    return () => { cancelled = true; };
  }, [supabaseToken, athleteId, attempt, failOpen]);

  if (athleteId && refusedFor === athleteId) {
    return <CoverThread athleteId={athleteId} segments={segments} className={className} layout={layout} onBack={onBack} />;
  }

  // The Stream token mint failing was invisible (useStreamToken returns null for
  // both "not yet" and "never") — the endless spinner of the bug report.
  const shownError = retrying ? null : error ?? (token.failed && autoRetry.current.exhausted ? THREAD_ERROR_FALLBACK : null);
  if (shownError) {
    return (
      <div dir="rtl">
        {/* The thread has no other exit on the chat screen, so a failed open keeps the way back. */}
        {onBack && (
          <button type="button" onClick={onBack} className="-ms-2 flex min-h-[44px] items-center gap-1 px-2 text-sm text-brand-600">
            <ChevronRight className="h-4 w-4" /> {t('allChats')}
          </button>
        )}
        <div className="flex items-center gap-2 py-6 text-xs text-ink-400">
          <MessageCircleOff className="h-3.5 w-3.5" />
          {t(shownError)}
        </div>
        <RetryButton onRetry={retry} />
      </div>
    );
  }
  if (!thread || !tokenData) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-brand-600" />
      </div>
    );
  }

  return (
    <ConnectedAcademyThread
      // Remounted per identity: the connection is keyed to the user, and reusing a
      // client across a switch is what the dev identity switcher trips over.
      key={`${tokenData.userId}:${attempt}`}
      tokenData={tokenData}
      onRetry={retry}
      onFail={failOpen}
      thread={thread}
      segments={segments}
      className={className}
      layout={layout}
      onBack={onBack}
    />
  );
}

/**
 * The staff thread is a full-screen flex column (StaffThreadScreen), and a `sheet`
 * transcript needs its parent to bound it (ThreadTranscript's `layout` doc). Without
 * this the transcript shrank to its content: a two-message thread took 304px of 844
 * and the composer floated mid-screen (brief 2026-11-18, 1.1), and long threads only
 * scrolled because flex-shrink happened to clamp them (1.4).
 */
export const STAFF_TRANSCRIPT_CLASS = 'min-h-0 flex-1';

/** Lines a coach sends a lot, one tap into the composer: their message keys. */
export const STAFF_QUICK_KEYS = ['quick1', 'quick2', 'quick3', 'quick4'] as const;

/** The quick lines in the viewer's language. Exported for the dev preview. */
export function useStaffQuickReplies(): string[] {
  const t = useTranslations('academyThreadPanel');
  return STAFF_QUICK_KEYS.map((k) => t(k));
}

function ConnectedAcademyThread({
  tokenData,
  thread,
  segments,
  className,
  layout,
  onBack,
  onRetry,
  onFail,
}: {
  onBack?: () => void;
  onRetry: () => void;
  /** The panel's silent auto-retry; true when it took the failure. */
  onFail?: (step: OpenStep, e?: unknown) => boolean;
  tokenData: StreamTokenData;
  thread: OpenedThread;
  segments?: SegmentVerdict[];
  className?: string;
  layout?: 'inline' | 'sheet';
}) {
  const t = useTranslations('academyThreadPanel');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  const staffQuick = useStaffQuickReplies();
  const client = useConnectedStreamClient(tokenData);
  const [channel, setChannel] = useState<StreamChannel | null>(null);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ThreadErrorKey | null>(null);
  const [seenAt, setSeenAt] = useState<string | null>(null);

  const sync = useCallback((ch: StreamChannel) => {
    const read = thread.showRead === true ? ch.state?.read?.[thread.athleteId]?.last_read : null;
    setSeenAt(read ? new Date(read).toISOString() : null);
    setMessages(toThreadMessages(
      (ch.state.messages ?? []) as unknown as StreamMessageLike[],
      { athleteId: thread.athleteId, mentorId: thread.mentorIds?.length ? thread.mentorIds : thread.mentorId },
    ));
  }, [thread.athleteId, thread.mentorId, thread.mentorIds, thread.showRead]);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    const ch = client.channel(CHANNEL_TYPE, thread.channelId);
    ch.watch()
      .then(() => {
        if (cancelled) return;
        setChannel(ch);
        sync(ch);
        // Marked read on open, not on scroll. The inbox ranks by unread, and a thread
        // you are looking at that still counts as unread sends you back to it.
        ch.markRead().catch(() => { /* a stale read marker is not worth an error */ });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        // Stream's own message is English ("Request failed with status code 403")
        // and says nothing a trainee can act on: logged, never rendered.
        if (onFail?.('stream-watch', e)) return;
        setError(THREAD_ERROR_FALLBACK);
      });

    // `message.updated` matters as much as `message.new` here: a revised weekly review
    // EDITS the card already in the thread (see academyFeedbackMessageId), so without
    // this the trainee keeps reading the superseded version until they reload.
    const onEvent = () => { if (!cancelled) sync(ch); };
    const subs = [
      ch.on('message.new', onEvent),
      ch.on('message.updated', onEvent),
      ch.on('message.deleted', onEvent),
      // The trainee opening the thread turns "✓ נשלח" into "✓✓ נקרא" live.
      ch.on('message.read', onEvent),
    ];

    return () => {
      cancelled = true;
      subs.forEach(s => s.unsubscribe());
      ch.stopWatching().catch(() => { /* unmounting anyway */ });
    };
  }, [client, thread.channelId, sync, onFail]);

  const onSend = async (text: string) => {
    setSending(true);
    setError(null);
    try {
      // Through OUR route, not `channel.sendMessage`. A message sent straight from the
      // browser to Stream never reaches this app, so nothing can notify the person it
      // is addressed to — see the route for why that made the thread quieter than the
      // WhatsApp group it replaces. Stream still delivers it to every watcher in
      // realtime, so the only cost is the round trip.
      const headers = await apiHeaders(true);
      const res = await fetch('/api/academy/threads/messages', {
        method: 'POST',
        headers,
        body: JSON.stringify({ athleteId: thread.athleteId, text }),
      }).catch((e: unknown) => { console.error('academy thread send', e); return null; });
      const payload = await res?.json().catch(() => null);
      // It may have arrived, with its notification: not called "not sent".
      if (!res || gotNoAnswer(res, payload)) throw new ThreadError('noAnswer');
      if (!res.ok) {
        // The route's `error` is English in all six of its branches, `String(err)`
        // included — logged, never shown. See THREAD_ERROR_KEY above.
        console.error('POST /api/academy/threads/messages', res.status, payload?.error);
        throw new ThreadError('sendFailed');
      }
    } catch (e: unknown) {
      // Surfaced, and `false` puts the text back in the composer `ThreadTranscript` cleared.
      // Our own copy only: a network throw's message ("Load failed") belongs in the console.
      if (!(e instanceof ThreadError)) console.error('academy thread send', e);
      setError(e instanceof ThreadError ? e.key : 'sendFailed');
      return false;
    } finally {
      setSending(false);
    }
  };

  // A failed `watch()` sets `error` but leaves `channel` null — checked first, or the
  // failure hides behind the spinner forever.
  if (!channel && error) {
    return (
      <div dir="rtl">
        <div className="flex items-center gap-2 py-6 text-xs text-ink-400">
          <MessageCircleOff className="h-3.5 w-3.5" />
          {t(error === 'noAnswer' ? THREAD_ERROR_FALLBACK : error)}
        </div>
        <RetryButton onRetry={onRetry} />
      </div>
    );
  }
  if (!client || !channel) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-brand-600" />
      </div>
    );
  }

  const transcript = (
    <ThreadTranscript
      messages={messages}
      viewerSeat={thread.seat}
      viewerId={thread.viewerId ?? null}
      segments={segments}
      onSend={onSend}
      sending={sending}
      error={error && (error === 'noAnswer' ? tDoubt('noAnswer') : t(error))}
      className={onBack ? cn(STAFF_TRANSCRIPT_CLASS, className) : className}
      layout={onBack ? 'sheet' : layout}
      seenAt={seenAt}
      quickReplies={thread.seat === 'trainee' ? undefined : staffQuick}
    />
  );
  if (!onBack) return transcript;
  // Staff, one conversation: the whole screen, like WhatsApp (mockup chat-v2, Ofer 10-20:
  // "looks bad" — it sat in a card under the academy's title and tabs). Over the tab bar
  // too; ‹ goes back to the list.
  return (
    <StaffThreadScreen name={thread.name} athleteId={thread.athleteId} onBack={onBack}>
      {transcript}
    </StaffThreadScreen>
  );
}

/** The staff full-screen shell around one thread. Exported for the dev preview. */
export function StaffThreadScreen({ name, athleteId, onBack, children }: {
  name: string; athleteId: string; onBack: () => void; children: ReactNode;
}) {
  // 100dvh rather than inset-0, and the visual viewport's box while the keyboard is
  // open, so the composer stays above it (brief 2026-11-18, 3.1; unverified on a device).
  const box = useVisualViewportBox();
  return (
    <div dir="rtl" data-testid="staff-thread-screen" style={box ?? undefined}
      className="fixed inset-x-0 top-0 z-[60] flex h-[100dvh] flex-col bg-[#efe7de] pt-[env(safe-area-inset-top)]">
      <ThreadHeader name={name} athleteId={athleteId} onBack={onBack} />
      {children}
    </div>
  );
}

function ThreadHeader({ name, athleteId, onBack }: { name: string; athleteId: string; onBack: () => void }) {
  const t = useTranslations('academyThreadPanel');
  return (
    <div className="flex shrink-0 items-center gap-2.5 border-b border-[#e2e2e2] bg-[#f7f7f7] px-1.5 py-1.5">
      <button type="button" onClick={onBack} aria-label={t('allChats')}
        className="grid h-11 w-11 shrink-0 place-items-center text-brand-600">
        <ChevronRight className="h-6 w-6" />
      </button>
      <ChatAvatar row={{ athleteId, name }} size={38} />
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[16.5px] text-ink-900" dir="auto">{name}</b>
        <small className="block text-[12px] text-ink-400">{t('headerSub')}</small>
      </span>
    </div>
  );
}

/** The way out of a failed open: start the whole open over. */
function RetryButton({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('academyThreadPanel');
  return (
    <button
      type="button"
      onClick={onRetry}
      className="flex min-h-[44px] items-center px-2 text-sm font-semibold text-brand-600"
    >
      {t('retry')}
    </button>
  );
}
