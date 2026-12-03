'use client';

/**
 * /dashboard/photos/albums — the gallery's albums on the web (task 248), over #289's API: the
 * club's photo folders grouped per club week or per event, newest first, paged; `?album=<key>`
 * opens one album as a grid, and a tap opens the in-page viewer. Member-only (both routes are
 * requireMember) and behind native_photos, the app's gallery flag. Every image is a short-lived
 * signed link painted in the page — never opened in a tab, no save/share in the viewer.
 */

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { useFeatureState } from '@/lib/features/use-feature';
import { SkeletonList } from '@/components/ui';
import { MediaViewer } from '@/components/photos/MediaViewer';
import {
  albumPhotosUrl, albumRange, albumViewerItems, albumsUrl, appendUnique, cleanAlbumKey, cleanBy,
  type AlbumCard, type AlbumPhoto, type AlbumPhotosPage, type AlbumsPage,
} from '@/lib/photos/albums-web';
import { cn } from '@/lib/utils';

type Load = 'idle' | 'loading' | 'failed';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: await apiHeaders(), cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

function AlbumList({ by }: { by: 'week' | 'event' }) {
  const t = useTranslations('albums');
  const [albums, setAlbums] = useState<AlbumCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [load, setLoad] = useState<Load>('idle');

  const more = useCallback(async (from: string | null, reset = false) => {
    setLoad('loading');
    try {
      const page = await getJson<AlbumsPage>(albumsUrl(by, from));
      setConfigured(page.configured);
      setAlbums((prev) => appendUnique(reset ? [] : prev, page.albums, (a) => a.key));
      setCursor(page.nextCursor);
      setDone(!page.nextCursor);
      setLoad('idle');
    } catch { setLoad('failed'); }
  }, [by]);
  useEffect(() => { setAlbums([]); setDone(false); void more(null, true); }, [more]);

  if (!configured) return <p className="py-8 text-center text-ink-400">{t('notConfigured')}</p>;
  return (
    <>
      {!albums.length && load === 'loading' && <SkeletonList count={4} />}
      {!albums.length && load === 'idle' && done && <p className="py-8 text-center text-ink-400">{t('empty')}</p>}
      <ul className="grid grid-cols-2 gap-3">
        {albums.map((a) => (
          <li key={a.key}>
            <Link href={`?by=${by}&album=${encodeURIComponent(a.key)}`} className="block overflow-hidden rounded-2xl bg-card active:opacity-80">
              <div className="aspect-[4/3] bg-page bg-cover bg-center" style={a.coverBlur ? { backgroundImage: `url(${a.coverBlur})` } : undefined}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {a.covers[0] && <img src={a.covers[0]} alt="" loading="lazy" className="h-full w-full object-cover" draggable={false} />}
              </div>
              <div className="px-3 py-2">
                <b dir="auto" className="block truncate text-[14px] font-semibold text-ink-900">{a.title}</b>
                <small className="block text-12 text-ink-400"><bdi dir="ltr">{albumRange(a.from, a.to)}</bdi> · {t('count', { n: a.count })}</small>
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {load === 'failed' && <p className="mt-3 text-sm font-bold text-accent-red-ink">{t('loadFail')}</p>}
      {!done && albums.length > 0 && (
        <button type="button" disabled={load === 'loading'} onClick={() => void more(cursor)}
          className="mt-4 min-h-[44px] w-full rounded-full bg-card text-[15px] font-bold text-brand disabled:opacity-50">{t('more')}</button>
      )}
    </>
  );
}

function AlbumView({ albumKey, by }: { albumKey: string; by: 'week' | 'event' }) {
  const t = useTranslations('albums');
  const [meta, setMeta] = useState<AlbumPhotosPage['album'] | null>(null);
  const [photos, setPhotos] = useState<AlbumPhoto[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [load, setLoad] = useState<Load>('idle');
  const [missing, setMissing] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);

  const more = useCallback(async (offset: number, reset = false) => {
    setLoad('loading');
    try {
      const page = await getJson<AlbumPhotosPage>(albumPhotosUrl(albumKey, offset));
      setMeta(page.album);
      setPhotos((prev) => appendUnique(reset ? [] : prev, page.photos, (p) => p.id));
      setNext(page.nextOffset);
      setLoad('idle');
    } catch (e) {
      if (String((e as Error).message) === '404') setMissing(true);
      setLoad('failed');
    }
  }, [albumKey]);
  useEffect(() => { setPhotos([]); setMissing(false); void more(0, true); }, [more]);

  return (
    <>
      <div className="flex h-11 items-center">
        <Link href={`?by=${by}`} className="inline-flex min-h-[44px] items-center text-[17px] text-brand">‹ {t('title')}</Link>
      </div>
      {meta && (
        <div className="pb-3">
          <h2 dir="auto" className="text-[24px] font-extrabold text-ink-900">{meta.title}</h2>
          <p className="text-[13px] text-ink-400"><bdi dir="ltr">{albumRange(meta.from, meta.to)}</bdi> · {t('count', { n: meta.count })}</p>
        </div>
      )}
      {missing && <p className="py-8 text-center text-ink-400">{t('notFound')}</p>}
      {!photos.length && load === 'loading' && <SkeletonList count={3} />}
      <ul className="grid grid-cols-3 gap-1">
        {photos.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => setViewing(p.id)} aria-label={t('open')} className="block aspect-square w-full overflow-hidden rounded-md bg-page bg-cover bg-center"
              style={p.blur ? { backgroundImage: `url(${p.blur})` } : undefined}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {p.thumb && <img src={p.thumb} alt="" loading="lazy" className="h-full w-full object-cover" draggable={false} />}
            </button>
          </li>
        ))}
      </ul>
      {load === 'failed' && !missing && <p className="mt-3 text-sm font-bold text-accent-red-ink">{t('loadFail')}</p>}
      {next != null && photos.length > 0 && (
        <button type="button" disabled={load === 'loading'} onClick={() => void more(next)}
          className="mt-4 min-h-[44px] w-full rounded-full bg-card text-[15px] font-bold text-brand disabled:opacity-50">{t('more')}</button>
      )}
      {viewing && (
        <MediaViewer plain items={albumViewerItems(photos)} startId={viewing} title={meta?.title ?? ''} onClose={() => setViewing(null)} />
      )}
    </>
  );
}

function Albums() {
  const t = useTranslations('albums');
  const on = useFeatureState('native_photos');
  const q = useSearchParams();
  const by = cleanBy(q.get('by'));
  const album = cleanAlbumKey(q.get('album'));
  if (on === null) return <SkeletonList count={4} />;
  if (!on) return <p className="p-6 text-center text-ink-400">{t('off')}</p>;
  return (
    <>
      {!album && (
        <>
          <h1 className="py-3 text-[30px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
          <div className="mb-3 inline-flex rounded-full bg-card p-1" role="tablist">
            {(['week', 'event'] as const).map((k) => (
              <Link key={k} href={`?by=${k}`} role="tab" aria-selected={by === k}
                className={cn('min-h-[36px] rounded-full px-4 py-1.5 text-[14px] font-bold', by === k ? 'bg-brand text-white' : 'text-ink-500')}>
                {t(k === 'week' ? 'byWeek' : 'byEvent')}
              </Link>
            ))}
          </div>
          <AlbumList key={by} by={by} />
        </>
      )}
      {album && <AlbumView key={album} albumKey={album} by={by} />}
    </>
  );
}

export default function AlbumsPage() {
  return <div className="mx-auto max-w-2xl pb-8" dir="rtl"><Suspense><Albums /></Suspense></div>;
}
