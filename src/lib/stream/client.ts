'use client';

import { errorCode } from '@/lib/errors/swallowed';
import { useState, useEffect } from 'react';
import { Streami18n, useCreateChatClient } from 'stream-chat-react';
import type { StreamChat } from 'stream-chat';

export interface StreamTokenData {
  apiKey: string;
  userId: string;
  token: string;
  userName: string;
  /** Optional role label for UI (רץ / מאמן / …) */
  roleLabel?: string;
  /** Whether the verified app identity may perform staff-only chat actions. */
  isStaff?: boolean;
  /** Club / Google profile photo when available */
  imageUrl?: string | null;
}

/** Fetches a Stream user token. Returns null until ready. */
export function useStreamToken(supabaseToken: string | null): StreamTokenData | null {
  return useStreamTokenState(supabaseToken).data;
}

/**
 * Same as useStreamToken, plus whether the mint FAILED — so a screen can say so
 * instead of treating "no token yet" and "no token ever" as the same spinner.
 * `attempt` re-runs the request when it changes (a retry button).
 */
export function useStreamTokenState(
  supabaseToken: string | null,
  attempt = 0,
): { data: StreamTokenData | null; failed: boolean } {
  const [tokenData, setTokenData] = useState<StreamTokenData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!supabaseToken) {
      setTokenData(null);
      return;
    }
    let cancelled = false;
    fetch('/api/run-chat/token', {
      method: 'POST',
      headers: { Authorization: `Bearer ${supabaseToken}` },
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled) return;
        if (d?.token && d?.apiKey && d?.userId) setTokenData(d);
        else setFailed(true);
      })
      .catch((error) => {
        console.error('Chat token not read:', errorCode(error));
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, [supabaseToken, attempt]);

  return { data: tokenData, failed };
}

/**
 * Connects a StreamChat client. MUST only be called from a component that
 * mounts after tokenData is available — passing an empty token throws
 * "User token can not be empty" from TokenManager.
 */
export function useConnectedStreamClient(tokenData: StreamTokenData): StreamChat | undefined {
  const displayName = tokenData.roleLabel
    ? `${tokenData.userName} · ${tokenData.roleLabel}`
    : tokenData.userName;

  return useCreateChatClient({
    apiKey: tokenData.apiKey,
    tokenOrProvider: tokenData.token,
    userData: {
      id: tokenData.userId,
      name: displayName,
      ...(tokenData.imageUrl ? { image: tokenData.imageUrl } : {}),
    },
  }) ?? undefined;
}

/** Hebrew UI strings — use translationsForLanguage so we don't wipe Stream defaults
 *  (wiping them broke timestamp formatting → raw ISO strings overlapping reactions). */
export function buildI18n() {
  return new Streami18n({
    language: 'en',
    translationsForLanguage: {
      'Nothing yet...': 'אין הודעות עדיין...',
      'Type a message': 'כתיבת הודעה',
      'Send a message': 'כתיבת הודעה',
      Send: 'שליחה',
      'Message deleted': 'ההודעה נמחקה',
      'This message was deleted...': 'הודעה זו נמחקה...',
      Reply: 'תגובה',
      replyCount_one: 'תגובה אחת',
      replyCount_other: '{{ count }} תגובות',
      Thread: 'שרשור',
      'Thread reply': 'תגובה בשרשור',
      'Thread Reply': 'תגובה בשרשור',
      'Reply to a message to start a thread': 'תגובה להודעה פותחת שרשור',
      'Quote Reply': 'תגובה עם ציטוט',
      Pin: 'נעיצה',
      Unpin: 'ביטול נעיצה',
      'Copy Message': 'העתקת הודעה',
      'Edit Message': 'עריכת הודעה',
      Edit: 'עריכה',
      'Delete message': 'מחיקת הודעה',
      Delete: 'מחיקה',
      'Mark as unread': 'סימון כלא נקרא',
      Flag: 'דיווח',
      Mute: 'השתקה',
      'Loading...': 'בטעינה...',
      'Connection failure, reconnecting now...': 'שגיאת חיבור, מתחברים מחדש...',
      'Error connecting to chat, refresh the page to try again.': 'שגיאה בחיבור. כדאי לרענן את הדף.',
      '{{count}} unread_one': 'לא נקרא {{count}}',
      '{{count}} unread_other': 'לא נקראו {{count}}',
      'timestamp/MessageTimestamp':
        '{{ timestamp | timestampFormatter(calendar: false; format: HH:mm) }}',
      'timestamp/DateSeparator':
        '{{ timestamp | timestampFormatter(calendar: true; calendarFormats: { "sameDay": "[היום]", "nextDay": "[מחר]", "lastDay": "[אתמול]", "nextWeek": "DD/MM", "lastWeek": "DD/MM", "sameElse": "DD/MM/YYYY" }) }}',
      'timestamp/relativeToday': 'היום',
      'timestamp/relativeYesterday': 'אתמול',
    },
  });
}

export function formatMessageTime(date: Date): string {
  return date.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
}
