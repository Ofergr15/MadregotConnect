'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ImagePlus, Loader2 } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { MediaViewer } from '@/components/photos/MediaViewer';
import { clientMessageId, type ThreadLine } from '@/lib/group-chat/web';
import { bubbleSrc, hasChatPhoto, msUntilRefresh, photoBatches, pickProblem, viewerItems, type PickProblem, type SignedPhoto } from '@/lib/group-chat/web-photos';

/**
 * Photo messages in the web group chat (task 246), behind native_chat_photos.
 * Links are signed per read (GET /api/group-chat/photos, member-gated, 5 min) and re-asked before
 * they expire; a photo opens in the in-page viewer with no save/share, so a private-bucket link is
 * never opened in a tab or handed out.
 */
export function useChatPhotos(groupId: string) {
  const [byMessage, setByMessage] = useState<Map<string, SignedPhoto[]>>(new Map());
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  /** Messages whose links were asked for and did not come. */
  const [unsigned, setUnsigned] = useState<ReadonlySet<string>>(new Set());
  const inflight = useRef(new Set<string>());

  const sign = useCallback(async (lines: ThreadLine[], fresh = false) => {
    const done = fresh ? new Set<string>() : new Set([...byMessage.keys(), ...inflight.current]);
    for (const ids of photoBatches(lines, done)) {
      ids.forEach((id) => inflight.current.add(id));
      let came = false;
      try {
        const qs = new URLSearchParams({ groupId, messageIds: ids.join(',') });
        const res = await fetch(`/api/group-chat/photos?${qs}`, { headers: await apiHeaders(), cache: 'no-store' });
        if (!res.ok) continue;
        const body = (await res.json()) as { photos: Record<string, SignedPhoto[]>; expiresAt: string };
        setByMessage((m) => { const n = new Map(m); for (const [k, v] of Object.entries(body.photos)) n.set(k, v); return n; });
        setExpiresAt(body.expiresAt);
        came = true;
      } catch { /* the bubble says so and offers to ask again */ } finally {
        ids.forEach((id) => inflight.current.delete(id));
        setUnsigned((was) => { const n = new Set(was); for (const id of ids) if (came) n.delete(id); else n.add(id); return n; });
      }
    }
  }, [byMessage, groupId]);

  return { byMessage, expiresAt, unsigned, sign };
}

export function ChatPhotoBubble({ line, photos, failed = false, onOpen, onRetry }: {
  line: ThreadLine; photos: SignedPhoto[] | undefined; onOpen: (id: string) => void;
  /** The links did not come. */
  failed?: boolean;
  /** Asks for new links: an old one that ran out never loads again. */
  onRetry?: () => Promise<void> | void;
}) {
  const t = useTranslations('groupChat');
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  if (!hasChatPhoto(line.attachments)) return null;
  const again = async () => { await onRetry?.(); setBroken(new Set()); };
  const notLoaded = (key?: string) => (
    <button key={key} type="button" onClick={() => { void again(); }} className="mb-1 grid h-40 w-56 place-items-center rounded-xl bg-page px-4 text-center text-[13px] font-semibold text-ink-500">
      {t('photoNotLoaded')}
    </button>
  );
  if (!photos?.length) return failed ? notLoaded() : <div className="mb-1 grid h-40 w-56 place-items-center rounded-xl bg-page text-[12px] text-ink-400">{t('photo')}</div>;
  return (
    <div className="mb-1 flex flex-wrap gap-1">
      {photos.map((p) => {
        const src = bubbleSrc(p);
        if (!src || broken.has(src)) return notLoaded(p.photoId);
        return (
          <button key={p.photoId} type="button" onClick={() => onOpen(p.photoId)} aria-label={t('openPhoto')}
            className="overflow-hidden rounded-xl bg-page">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt="" className="max-h-64 w-56 object-cover" draggable={false} onError={() => setBroken((was) => new Set(was).add(src))} />
          </button>
        );
      })}
    </div>
  );
}

/** The composer's photo button: pick, check in the browser, upload as one photo message (POST /api/group-chat/photos). */
export function ChatPhotoPicker({ groupId, onProblem }: { groupId: string; onProblem: (p: PickProblem | 'failed') => void }) {
  const t = useTranslations('groupChat');
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    const problem = pickProblem(file);
    if (problem) { onProblem(problem); return; }
    setBusy(true);
    onProblem(null);
    try {
      const form = new FormData();
      form.set('groupId', groupId);
      form.set('file', file);
      form.set('id', clientMessageId());
      const res = await fetch('/api/group-chat/photos', { method: 'POST', headers: await apiHeaders(), body: form });
      if (!res.ok) onProblem(res.status === 415 ? 'type' : res.status === 413 ? 'size' : 'failed');
    } catch {
      onProblem('failed');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" className="hidden" tabIndex={-1} aria-label={t('sendPhoto')}
        data-testid="chat-photo-input" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} aria-label={t('sendPhoto')}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-brand active:bg-page disabled:opacity-50">
        {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <ImagePlus className="h-5 w-5" aria-hidden />}
      </button>
    </>
  );
}

/** Re-signs the thread's photos before the links run out. */
export function useRefreshBeforeExpiry(expiresAt: string | null, refresh: () => void) {
  useEffect(() => {
    if (!expiresAt) return;
    const id = setTimeout(refresh, msUntilRefresh(expiresAt));
    return () => clearTimeout(id);
  }, [expiresAt, refresh]);
}

export function ChatPhotoViewer({ order, byMessage, startId, title, onClose }: {
  order: string[]; byMessage: Map<string, SignedPhoto[]>; startId: string; title: string; onClose: () => void;
}) {
  return <MediaViewer plain items={viewerItems(order, byMessage)} startId={startId} title={title} onClose={onClose} />;
}
