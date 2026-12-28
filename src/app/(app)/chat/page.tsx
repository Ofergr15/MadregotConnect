'use client';

/**
 * /chat — the web's group chat list (task 245), where a chat push lands without a group
 * (groupChatUrl is /chat/<groupId>). One row per chat the member sits in, newest first.
 *
 * - Unread badge per row: brand blue, or grey and "quiet" when the member muted that chat.
 *   The total at the top leaves muted chats out (server rule, GET /api/group-chat).
 * - The bell mutes/unmutes for this member only (PUT /api/group-chat/mute), behind native_chat_mute.
 * - The whole page is behind native_pack_chat, the same flag as the app's group chat.
 */

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronLeft, MessagesSquare } from 'lucide-react';
import { useApi } from '@/lib/api';
import { useFeatureState } from '@/lib/features/use-feature';
import { LoadError, SkeletonList } from '@/components/ui';
import { MuteToggle } from '@/components/group-chat/MuteToggle';
import { badgeOf, lastAtLabel, withMuted, type ChatList, type MuteFailure } from '@/lib/group-chat/web';
import { cn } from '@/lib/utils';

export default function GroupChatListPage() {
  const t = useTranslations('groupChat');
  const chatOn = useFeatureState('native_pack_chat');
  const muteOn = useFeatureState('native_chat_mute') === true;
  const { data, error, mutate } = useApi<ChatList>(chatOn ? '/api/group-chat' : null);
  const [notice, setNotice] = useState<MuteFailure | null>(null);

  if (chatOn === false) return <p className="p-6 text-center text-ink-400" dir="rtl">{t('off')}</p>;

  const setMuted = (groupId: string, muted: boolean) => {
    if (data) void mutate(withMuted(data, groupId, muted), { revalidate: false });
  };

  return (
    <div className="mx-auto max-w-xl pb-8" dir="rtl">
      <div className="flex items-center gap-3 py-3">
        <span aria-hidden className="grid h-[46px] w-[46px] place-items-center rounded-[12px] bg-brand text-white">
          <MessagesSquare className="h-6 w-6" />
        </span>
        <h1 className="flex-1 text-[30px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
        {!!data?.unreadTotal && (
          <span className="rounded-full bg-orange px-2.5 py-0.5 text-[13px] font-extrabold text-white">
            <span aria-hidden>{data.unreadTotal}</span>
            <span className="sr-only">{t('unreadTotal', { n: data.unreadTotal })}</span>
          </span>
        )}
      </div>

      {notice && (
        <p role="status" className="mb-3 rounded-xl bg-card px-3.5 py-2.5 text-[14px] font-semibold text-accent-red-ink">
          {t(`muteFail.${notice}`)}
        </p>
      )}
      {data?.streamError && <p className="mb-3 text-[13px] text-ink-400">{t('streamDown')}</p>}
      {(chatOn === null || (!data && !error)) && <SkeletonList count={4} />}
      {error && (data
        ? <p className="text-sm font-bold text-accent-red-ink">{t('loadFail')}</p>
        : <LoadError onRetry={() => { void mutate(); }} />)}
      {data && !data.chats.length && <p className="py-8 text-center text-ink-400">{t('empty')}</p>}

      {!!data?.chats.length && (
        <ul className="overflow-hidden rounded-2xl bg-card">
          {data.chats.map((c) => {
            const badge = badgeOf(c);
            return (
              <li key={c.groupId} className="flex items-center border-b border-page last:border-b-0">
                <Link href={`/chat/${encodeURIComponent(c.groupId)}`} className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 px-3.5 py-2 active:bg-page">
                  <span className="min-w-0 flex-1">
                    <b dir="auto" className="block truncate text-[15px] font-semibold text-ink-900">{c.name}</b>
                    <small dir="auto" className="block truncate text-12 text-ink-400">
                      {c.lastText ? `${c.lastAuthorName ? `${c.lastAuthorName.split(' ')[0]}: ` : ''}${c.lastText}` : t('noMessages')}
                    </small>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <small className="text-[11px] text-ink-400">{lastAtLabel(c.lastAt)}</small>
                    {badge && (
                      <span data-quiet={badge.quiet ? '' : undefined}
                        className={cn('min-w-[22px] rounded-full px-1.5 text-center text-[12px] font-extrabold',
                          badge.quiet ? 'bg-page text-ink-400' : 'bg-brand text-white')}>
                        {/* aria-label on a plain span is ignored; the count is read from the hidden text (task 262). */}
                        <span aria-hidden>{badge.count}</span>
                        <span className="sr-only">{badge.quiet ? t('unreadQuiet', { n: c.unread }) : t('unread', { n: c.unread })}</span>
                      </span>
                    )}
                  </span>
                  <ChevronLeft className="h-4 w-4 text-ink-300" aria-hidden />
                </Link>
                {muteOn && (
                  <MuteToggle groupId={c.groupId} muted={!!c.muted} className="me-1"
                    onChange={(m) => { setNotice(null); setMuted(c.groupId, m); }} onFail={setNotice} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
