'use client';

/**
 * /chat/<groupId> — one group chat on the web (task 245); the URL a chat push opens
 * (lib/group-chat/logic.ts groupChatUrl). Opens the chat with POST /api/group-chat (membership
 * gate, channel find-or-create), then reads it live. The bell in the header mutes it for this
 * member (native_chat_mute). Behind native_pack_chat.
 * Task 246: photo messages (native_chat_photos) — send from the composer, signed links per read,
 * opened in the in-page viewer.
 */

import { use, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { useFeatureState } from '@/lib/features/use-feature';
import { useStreamTokenState } from '@/lib/stream/client';
import { GroupChatThread } from '@/components/group-chat/GroupChatThread';
import { MuteToggle } from '@/components/group-chat/MuteToggle';
import { ChatPhotoBubble, ChatPhotoPicker, ChatPhotoViewer, useChatPhotos, useRefreshBeforeExpiry } from '@/components/group-chat/ChatPhotos';
import { withMuted, type ChatList, type MuteFailure, type ThreadLine } from '@/lib/group-chat/web';
import type { ReceiptFacts } from '@/lib/group-chat/receipts';
import type { PickProblem } from '@/lib/group-chat/web-photos';
import { BackNav, LoadError } from '@/components/ui';

interface Opened { groupId: string; name: string; channelId: string; viewerId: string | null; receipts?: ReceiptFacts }

export default function GroupChatPage({ params }: { params: Promise<{ groupId: string }> }) {
  const { groupId: raw } = use(params);
  const groupId = decodeURIComponent(raw);
  const t = useTranslations('groupChat');
  const chatOn = useFeatureState('native_pack_chat');
  const muteOn = useFeatureState('native_chat_mute') === true;
  const { data: list, mutate } = useApi<ChatList>(chatOn ? '/api/group-chat' : null);
  const receiptsOn = useFeatureState('chat_receipts_web') === true;
  const [opened, setOpened] = useState<Opened | null>(null);
  const [openFail, setOpenFail] = useState<'forbidden' | 'failed' | null>(null);
  const [bearer, setBearer] = useState<string | null>(null);
  const [notice, setNotice] = useState<MuteFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const token = useStreamTokenState(bearer, attempt);
  const photosOn = useFeatureState('native_chat_photos') === true;
  const photos = useChatPhotos(groupId);
  const lines = useRef<ThreadLine[]>([]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [photoProblem, setPhotoProblem] = useState<PickProblem | 'failed'>(null);
  const { sign } = photos;
  const onLines = useCallback((l: ThreadLine[]) => { lines.current = l; if (photosOn) void sign(l); }, [photosOn, sign]);
  const resign = useCallback(() => { if (photosOn) void sign(lines.current, true); }, [photosOn, sign]);
  useRefreshBeforeExpiry(photos.expiresAt, resign);

  useEffect(() => {
    if (!chatOn) return;
    let cancelled = false;
    setOpenFail(null);
    void (async () => {
      try {
        const headers = await apiHeaders(true);
        const auth = headers.Authorization ?? headers.authorization ?? '';
        if (!cancelled) setBearer(auth.replace(/^Bearer\s+/i, '') || null);
        const res = await fetch('/api/group-chat', { method: 'POST', headers, body: JSON.stringify({ groupId, ...(receiptsOn ? { receipts: true } : {}) }) });
        if (cancelled) return;
        if (res.status === 403 || res.status === 404) { setOpenFail('forbidden'); return; }
        if (!res.ok) { setOpenFail('failed'); return; }
        setOpened(await res.json() as Opened);
      } catch {
        if (!cancelled) setOpenFail('failed');
      }
    })();
    return () => { cancelled = true; };
  }, [chatOn, groupId, receiptsOn, attempt]);

  if (chatOn === false) return <p className="p-6 text-center text-ink-400" dir="rtl">{t('off')}</p>;
  const muted = !!list?.chats.find((c) => c.groupId === groupId)?.muted;

  return (
    <div className="mx-auto flex max-w-xl flex-col pb-4" dir="rtl">
      <div className="flex h-11 items-center">
        <BackNav label={t('title')} href="/chat" swipe={false} className="mb-0" />
      </div>
      <div className="flex items-center gap-2 pb-3">
        <h1 dir="auto" className="flex-1 truncate text-[26px] font-extrabold text-ink-900">{opened?.name ?? ''}</h1>
        {muteOn && list && (
          <MuteToggle groupId={groupId} muted={muted} onFail={setNotice}
            onChange={(m) => { setNotice(null); void mutate(withMuted(list, groupId, m), { revalidate: false }); }} />
        )}
      </div>
      {muted && <p className="mb-2 text-[13px] text-ink-400">{t('mutedNote')}</p>}
      {notice && <p role="status" className="mb-2 text-[14px] font-semibold text-accent-red-ink">{t(`muteFail.${notice}`)}</p>}
      {openFail === 'forbidden' && <p className="py-6 text-center font-bold text-accent-red-ink">{t('forbidden')}</p>}
      {openFail !== 'forbidden' && (openFail || token.failed) && <LoadError onRetry={() => setAttempt((n) => n + 1)} />}
      {photoProblem && <p role="alert" className="mb-2 text-[14px] font-semibold text-accent-red-ink">{t(`photoFail.${photoProblem}`)}</p>}
      {!openFail && opened && token.data && (
        <GroupChatThread tokenData={token.data} groupId={groupId} channelId={opened.channelId} viewerId={opened.viewerId} receipts={opened.receipts}
          onLines={onLines}
          renderExtra={(l) => <ChatPhotoBubble line={l} photos={photosOn ? photos.byMessage.get(l.id) : undefined} failed={photosOn && photos.unsigned.has(l.id)} onOpen={setViewing}
            onRetry={() => sign([l], true)} />}
          composerExtra={photosOn ? <ChatPhotoPicker groupId={groupId} onProblem={setPhotoProblem} /> : undefined} />
      )}
      {viewing && (
        <ChatPhotoViewer order={lines.current.map((l) => l.id)} byMessage={photos.byMessage} startId={viewing}
          title={opened?.name ?? ''} onClose={() => setViewing(null)} />
      )}
      {!openFail && !token.failed && !(opened && token.data) && <p className="py-6 text-center text-ink-400">{t('loading')}</p>}
    </div>
  );
}
