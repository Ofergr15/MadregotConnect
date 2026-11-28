// Web gallery albums (task 248) — the pure half of /dashboard/photos/albums over the #289 API
// (GET /api/photos/albums, /api/photos/albums/photos). Paging, dedupe and labels; pinned by
// photoAlbumsWeb.test.ts. Every image URL here is a short-lived signed link: the page paints it in
// an <img> and in the in-page viewer, and never navigates to it.

import { parseAlbumKey, type AlbumKind } from './albums';

export interface AlbumCard {
  key: string;
  kind: AlbumKind;
  title: string;
  from: string;
  to: string;
  count: number;
  covers: string[];
  coverBlur?: string | null;
  eventId?: string;
}
export interface AlbumsPage { configured: boolean; by: AlbumKind; albums: AlbumCard[]; nextCursor: string | null }

export interface AlbumPhoto { id: string; folderId: string; w: number | null; h: number | null; t: string | null; thumb: string | null; full: string | null; blur: string | null }
export interface AlbumPhotosPage { album: Omit<AlbumCard, 'covers' | 'coverBlur'>; photos: AlbumPhoto[]; nextOffset: number | null }

/** A `?album=` value worth asking the server for (it re-checks); anything else = the album list. */
export function cleanAlbumKey(raw: string | null): string | null {
  return parseAlbumKey(raw) ? raw : null;
}
export const cleanBy = (raw: string | null): AlbumKind => (raw === 'event' ? 'event' : 'week');

export function albumsUrl(by: AlbumKind, cursor: string | null): string {
  const qs = new URLSearchParams({ by });
  if (cursor) qs.set('cursor', cursor);
  return `/api/photos/albums?${qs}`;
}
export function albumPhotosUrl(key: string, offset: number): string {
  const qs = new URLSearchParams({ key });
  if (offset > 0) qs.set('offset', String(offset));
  return `/api/photos/albums/photos?${qs}`;
}

/** Append a page, keeping the first copy of any id (a page boundary can shift while new photos land). */
export function appendUnique<T>(prev: readonly T[], next: readonly T[], idOf: (x: T) => string): T[] {
  const seen = new Set(prev.map(idOf));
  return [...prev, ...next.filter((x) => { const id = idOf(x); if (seen.has(id)) return false; seen.add(id); return true; })];
}

/** "16.11–22.11", one day as "16.11", a span across years with the year on both ends. */
export function albumRange(from: string, to: string): string {
  const d = (iso: string, year: boolean) => {
    const [y, m, dd] = iso.split('-');
    return `${Number(dd)}.${Number(m)}${year ? `.${y.slice(2)}` : ''}`;
  };
  if (!from) return '';
  if (!to || from === to) return d(from, false);
  const years = from.slice(0, 4) !== to.slice(0, 4);
  return `${d(from, years)}–${d(to, years)}`;
}

/** The album's photos as viewer items, in shot order (the server's order). */
export function albumViewerItems(photos: readonly AlbumPhoto[]) {
  return photos.filter((p) => p.thumb || p.full).map((p) => ({
    kind: 'photo' as const, id: p.id, thumb: p.thumb, full: p.full ?? p.thumb, blur: p.blur, w: p.w, h: p.h, t: p.t,
  }));
}
