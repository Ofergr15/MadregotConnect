'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { uploadMedia, type FeedMedia } from '@/lib/feed-client';
import { MAX_SESSION_PHOTOS, cleanPhotosLink } from '@/lib/quality-session/photos';
import { parseAlbumLink } from '@/lib/quality-session/album-import';
import { cn } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';
import { ConfirmSheet, LoadError, SaveFailed } from '@/components/ui';

// "📸 תמונות מהאימון" at the bottom of the quality-session screen (#106, mockup
// ~/.cache/madregot/feed-photos-106/mockup-v2.html): paste the link to the
// photographer's album, optionally pick up to six photos for the feed, publish
// one card. A second publish updates the same card.
//
// The `!` on the buttons' looks is deliberate: the screen's stylesheet resets
// every button under .qsx (quality-session.css, `.qsx button{background:none;
// border:0}`), which outranks a single utility class.

interface Card { id: string; link: string; media: FeedMedia[] }

export function SessionPhotos({ date }: { date: string }) {
  const t = useTranslations('sessionPhotos');
  const { data, error, mutate } = useApi<{ card: Card | null; folder?: string | null; notify?: { open: boolean } }>(`/api/quality-session/photos?date=${date}`);
  const card = data?.card ?? null;
  const [link, setLink] = useState('');
  const [media, setMedia] = useState<FeedMedia[]>([]);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState<'upload' | 'import' | 'publish' | 'remove' | null>(null);
  const [pulled, setPulled] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [removeFailed, setRemoveFailed] = useState(false);
  /** Removing takes the published card out of everybody's feed, so it is asked first. */
  const [removing, setRemoving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // What is already published is the starting point for an edit.
  useEffect(() => {
    if (card) { setLink(card.link); setMedia(card.media); }
    // The folder made the evening before: its link is the field's starting value.
    else if (data?.folder) setLink((l) => l || data.folder!);
  }, [card?.id, data?.folder]); // eslint-disable-line react-hooks/exhaustive-deps

  const ok = !!cleanPhotosLink(link);
  const album = ok ? parseAlbumLink(link.trim()) : null;

  // A Drive folder or a Photos album: pull its first photos in by themselves, once
  // per link (Ofer: "it takes the link and pulls the photos straight in").
  const pull = async (target: string) => {
    if (!parseAlbumLink(target.trim()) || busy) return;
    setBusy('import');
    setMsg(null);
    try {
      const res = await fetch('/api/quality-session/photos/import', {
        method: 'POST',
        headers: { ...(await apiHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ link: target.trim() }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(out.error === 'not-shared'
          ? t('notShared')
          : out.error === 'no-photos' ? t('noPhotos') : t('pullFailed'));
        return;
      }
      setMedia(out.media);
      setPulled(target.trim());
      // Counts go in as strings so they render unformatted, as the template literal did.
      setMsg(out.found > out.media.length
        ? t('pulledSome', { n: String(out.media.length), found: String(out.found) })
        : t('pulled', { n: String(out.media.length) }));
    } catch {
      setMsg(t('pullFailed'));
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    // Only a fresh album link, and only before anything was picked by hand.
    if (!album || card || pulled === link.trim() || media.length > 0) return;
    const t = setTimeout(() => { void pull(link); }, 600);
    return () => clearTimeout(t);
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy('upload');
    setMsg(null);
    try {
      const room = MAX_SESSION_PHOTOS - media.length;
      const added: FeedMedia[] = [];
      for (const f of [...files].slice(0, room)) added.push(await uploadMedia(f));
      setMedia((m) => [...m, ...added]);
    } catch {
      setMsg(t('uploadFailed'));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const publish = async () => {
    if (!ok) return;
    setBusy('publish');
    setMsg(null);
    setRemoveFailed(false);
    try {
      const res = await fetch('/api/quality-session/photos', {
        method: 'POST',
        headers: { ...(await apiHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, link, media: media.map(({ path, w, h }) => ({ path, w, h })), notify }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'failed');
      setMsg(out.updated ? t('updated') : out.told ? t('publishedTold', { n: String(out.told) }) : t('published'));
      await mutate();
    } catch (e) {
      setMsg((e as Error).message === 'bad-link' ? t('badLink') : t('publishFailed'));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('remove'); setMsg(null); setRemoveFailed(false);
    try {
      const res = await fetch(`/api/quality-session/photos?date=${date}`, { method: 'DELETE', headers: await apiHeaders() });
      if (!res.ok) { setRemoveFailed(true); return; }
      setLink(''); setMedia([]); setMsg(t('removed'));
      await mutate();
    } catch {
      setRemoveFailed(true);
    } finally {
      setBusy(null);
    }
  };

  // An empty form would say that nothing is published, and publishing from it replaces the photos that are.
  if (error && !data) {
    return (
      <section className="mb-2 rounded-[20px] bg-white p-3.5" dir="rtl">
        <p className="text-[15px] font-black text-ink-900">{t('title')}</p>
        <LoadError onRetry={() => { void mutate(); }} />
      </section>
    );
  }

  return (
    <section className="mb-2 rounded-[20px] bg-white p-3.5" dir="rtl">
      <p className="text-[15px] font-black text-ink-900">{t('title')}</p>
      {card && <p className="mt-0.5 text-xs font-semibold text-accent-900">{t('alreadyInFeed')}</p>}
      {!card && data?.folder && (
        <a href={data.folder} target="_blank" rel="noopener noreferrer" className="mt-2 flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#E8F0FE] text-sm font-bold text-[#1967d2]">
          {t('folderLink')}
        </a>
      )}
      {!card && data?.folder && (
        <p className="mt-1 text-[11px] text-ink-400">{t('autoUploadHint')}</p>
      )}

      <label className="mt-3 block text-xs font-semibold text-ink-400" htmlFor="qs-photos-link">{t('linkLabel')}</label>
      <input
        id="qs-photos-link"
        type="url"
        inputMode="url"
        dir="ltr"
        value={link}
        onChange={(e) => setLink(e.target.value)}
        placeholder="https://photos.app.goo.gl/…"
        className="mt-1 block min-h-[44px] w-full rounded-xl border-[1.5px] border-page bg-white px-3 text-[15px] text-ink-900 focus:border-brand-600 focus:outline-none"
      />
      <p className="mt-1 text-[11px] text-ink-400">
        {busy === 'import'
          ? t('importing')
          : album ? t('hintAlbum') : t('hintAny')}
      </p>
      {album && media.length > 0 && pulled !== link.trim() && (
        <button type="button" onClick={() => { setMedia([]); void pull(link); }} className="mt-1 !text-xs font-bold !text-brand-600">
          {t('pull')}
        </button>
      )}

      <p className="mt-3 text-xs font-semibold text-ink-400">{t('feedPhotos', { max: String(MAX_SESSION_PHOTOS) })}</p>
      <div className="mt-1.5 grid grid-cols-4 gap-1.5">
        {media.map((m) => (
          <div key={m.path} className="relative aspect-square overflow-hidden rounded-lg bg-page">
            <SizedImg src={m.url} px={200} alt="" className="h-full w-full object-cover" />
            <button
              type="button"
              aria-label={t('removePhoto')}
              onClick={() => setMedia((all) => all.filter((x) => x.path !== m.path))}
              className="absolute end-0.5 top-0.5 flex h-6 w-6 items-center justify-center !rounded-full !bg-black/55 !text-center text-xs font-bold !text-white"
            >
              ✕
            </button>
          </div>
        ))}
        {media.length < MAX_SESSION_PHOTOS && (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy === 'upload'}
            className="flex aspect-square items-center justify-center !rounded-lg !border-2 !border-dashed !border-ink-300 !text-center text-2xl !text-ink-400"
          >
            {busy === 'upload' ? '…' : '+'}
          </button>
        )}
      </div>
      <input ref={fileRef} type="file" accept="image/*,image/heic,image/heif" multiple hidden onChange={(e) => pickFiles(e.target.files)} />

      {!card && data?.notify?.open !== false && (
        <label className="mt-3 flex min-h-[44px] items-center justify-between gap-3 text-sm text-ink-700">
          <span>{t('notify')}</span>
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="h-5 w-5 accent-brand-600" />
        </label>
      )}

      <button
        type="button"
        disabled={!ok || busy !== null}
        onClick={publish}
        className={cn('mt-3 block min-h-[48px] w-full !rounded-pill !bg-brand-600 !text-center text-[15px] font-extrabold !text-white', (!ok || busy) && 'opacity-50')}
      >
        {busy === 'publish' ? t('publishing') : card ? t('update') : t('publish')}
      </button>
      {card && (
        <button type="button" disabled={busy !== null} onClick={() => setRemoving(true)} className="mt-2 block min-h-[40px] w-full !text-center text-sm font-bold !text-ink-400">
          {t('remove')}
        </button>
      )}
      {removeFailed && <SaveFailed action className="mt-2 text-center" />}
      {msg && <p className="mt-2 text-center text-sm font-semibold text-ink-700">{msg}</p>}
      <ConfirmSheet
        open={removing}
        onOpenChange={setRemoving}
        title={t('removeTitle')}
        description={t('removeAsk')}
        confirmLabel={t('remove')}
        cancelLabel={t('removeCancel')}
        onConfirm={() => { void remove(); }}
      />
    </section>
  );
}
