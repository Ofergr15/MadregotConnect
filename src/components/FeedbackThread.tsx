'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Send, MessageCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { enterSends } from '@/lib/chat/composer-enter';
import { apiHeaders } from '@/lib/api';
import { announceReadOnly, useViewAsReadOnly } from '@/lib/view-as-person';

export interface ThreadMessage {
  id: string;
  body: string;
  createdAt: string;
  isMine: boolean;
  senderName: string | null;
  senderAvatarUrl: string | null;
  /** Sent by someone other than the runner whose feedback it is (lib/feedback/waiting.ts). */
  fromStaff?: boolean;
}

/**
 * Roadmap #1, Personal Chat & Feedback System — the threaded upgrade of the
 * old single one-shot coach_reply (migration 063). Embedded inline wherever
 * a feedback row is shown (the staff Workout Feedback list, the athlete's
 * own feedback page) — never a popup Sheet, matching where the old reply
 * composer already lived.
 */
// `viewerEmail` is only a "do we know who's looking yet" signal for skipping the
// fetch — the server takes the viewer's identity from the session, never from
// the request, so passing a different address here changes nothing.
//
// `seed` is for a screen that already has the thread. The coach's triage list
// renders one of these per feedback card, so left to fetch for itself this was
// one request per row on a page that routinely shows a hundred; that list now
// returns `messages` with each item and passes them straight in. Omit it and the
// component fetches its own thread, which is what the athlete's single-feedback
// page (one thread, one request) still does.
export function FeedbackThread({ feedbackId, viewerEmail, seed }: { feedbackId: string; viewerEmail: string; seed?: ThreadMessage[] }) {
  const t = useTranslations('feedbackThread');
  const readOnly = useViewAsReadOnly();
  const seeded = seed !== undefined;
  const [messages, setMessages] = useState<ThreadMessage[]>(seed || []);
  const [loading, setLoading] = useState(!seeded);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    if (!viewerEmail) { setLoading(false); return; }
    setLoading(true);
    apiHeaders()
      .then((headers) => fetch(`/api/workout-feedback/${feedbackId}/messages`, { headers }))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setMessages(data?.messages || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [feedbackId, viewerEmail]);

  // Seeded threads are already loaded, and re-reading them would put back the
  // request this prop exists to remove. Later revalidations of the seed are
  // deliberately ignored: messages the athlete sent from here are appended
  // locally, and taking a fresh list would drop them.
  useEffect(() => { if (!seeded) load(); }, [seeded, load]);

  useEffect(() => {
    if (!loading) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [loading, messages.length]);

  const handleSend = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      const res = await fetch(`/api/workout-feedback/${feedbackId}/messages`, {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || t('sendError'));
      setMessages((prev) => [...prev, { id: data.id, body, createdAt: data.createdAt, isMine: true, senderName: null, senderAvatarUrl: null }]);
      setDraft('');
    } catch (err: unknown) {
      setError((err as Error).message || t('sendError'));
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (enterSends(e)) { e.preventDefault(); handleSend(); }
  };

  if (loading) return null;

  return (
    <div className="mt-3 pt-3 border-t border-page/40">
      {messages.length > 0 && (
        <div ref={listRef} className="space-y-2 max-h-64 overflow-y-auto mb-2">
          {messages.map((m) => (
            <div key={m.id} className={cn('flex', m.isMine ? 'justify-end' : 'justify-start')}>
              <div
                className={cn(
                  'max-w-[80%] rounded-2xl px-3 py-2 text-sm',
                  m.isMine ? 'bg-brand-600 text-white' : 'bg-page/60 text-ink-700',
                )}
              >
                {!m.isMine && m.senderName && (
                  <p className="text-2xs font-bold text-brand-600 mb-0.5" dir="auto">{m.senderName}</p>
                )}
                <p dir="auto" className="whitespace-pre-wrap break-words">{m.body}</p>
              </div>
            </div>
          ))}
        </div>
      )}
      {messages.length === 0 && (
        <p className="flex items-center gap-1.5 text-2xs text-ink-400 mb-2">
          <MessageCircle className="h-3 w-3" />
          {t('empty')}
        </p>
      )}

      {error && <p className="text-2xs text-accent-red mb-1.5">{error}</p>}

      <div className="flex items-end gap-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('placeholder')}
          // A placeholder is not a name: it disappears the moment there is text,
          // and assistive tech is not required to read it at all. There is no
          // visible label to point at here (the composer sits under the thread
          // with no caption), so the accessible name is the placeholder's own copy.
          aria-label={t('placeholder')}
          rows={1}
          // `text-base`, not `text-sm`: iOS Safari zooms the whole page in when a
          // field under 16px takes focus, and it does not zoom back out — so a 14px
          // composer leaves the coach typing into a page they then have to pinch to
          // read. The 44px floor is the tap-target minimum the audit enforces.
          className="flex-1 bg-page/60 border border-page rounded-xl px-3 py-2.5 text-base text-ink-700 placeholder:text-ink-400 resize-none focus:outline-none focus:border-brand-600 min-h-[44px]"
        />
        <button
          // While an admin views the app as somebody (lib/view-as-person.ts) the
          // button stays grey and a tap explains why instead of sending.
          onClick={readOnly ? announceReadOnly : handleSend}
          disabled={!readOnly && (!draft.trim() || sending)}
          aria-disabled={readOnly || undefined}
          aria-label={t('send')}
          className={cn(
            'shrink-0 w-11 h-11 rounded-full flex items-center justify-center transition-all',
            draft.trim() && !sending && !readOnly ? 'bg-brand-600 text-white active:scale-90' : 'bg-page text-ink-400',
          )}
        >
          <Send className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
