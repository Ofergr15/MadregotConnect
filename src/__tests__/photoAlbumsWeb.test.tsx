// @vitest-environment happy-dom
/**
 * Web gallery albums (task 248) over #289's API: paging + dedupe, labels, and the page — closed
 * without native_photos, the album grid, and a photo opening IN the page (no save link, no share,
 * no navigation to the signed storage URL).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { albumPhotosUrl, albumRange, albumViewerItems, albumsUrl, appendUnique, cleanAlbumKey, cleanBy } from '@/lib/photos/albums-web';

let flags: Record<string, boolean> = {};
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: (k: string) => flags[k] === true }));
vi.mock('@/lib/api', () => ({ apiHeaders: vi.fn(async () => ({ Authorization: 'Bearer t' })) }));
let search = new URLSearchParams();
vi.mock('next/navigation', () => ({ useSearchParams: () => search }));

import AlbumsPage from '@/app/(app)/dashboard/photos/albums/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; flags = {}; search = new URLSearchParams(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const photo = (id: string) => ({ id, folderId: 'f', w: 4, h: 3, t: null, thumb: `https://signed/${id}@t`, full: `https://signed/${id}@f`, blur: null });

async function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AlbumsPage /></NextIntlClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

describe('albums — pure rules', () => {
  it('urls, keys and the by switch', () => {
    expect(albumsUrl('week', null)).toBe('/api/photos/albums?by=week');
    expect(albumsUrl('event', 'c1')).toBe('/api/photos/albums?by=event&cursor=c1');
    expect(albumPhotosUrl('week:2026-11-15', 0)).toBe('/api/photos/albums/photos?key=week%3A2026-11-15');
    expect(albumPhotosUrl('event:e1', 60)).toContain('offset=60');
    expect(cleanAlbumKey('week:2026-11-15')).toBe('week:2026-11-15'); // a Sunday: the plan week
    expect(cleanAlbumKey('week:2026-11-16')).toBeNull();
    expect(cleanAlbumKey('javascript:alert(1)')).toBeNull();
    expect(cleanBy('event')).toBe('event');
    expect(cleanBy('x')).toBe('week');
  });
  it('a page boundary that shifted never paints a photo twice', () => {
    expect(appendUnique([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }, { id: 'c' }], (x) => x.id).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
  it('date ranges', () => {
    expect(albumRange('2026-11-15', '2026-11-21')).toBe('15.11–21.11');
    expect(albumRange('2026-11-15', '2026-11-15')).toBe('15.11');
    expect(albumRange('2026-12-27', '2027-01-02')).toBe('27.12.26–2.1.27');
  });
  it('viewer items skip photos with no link at all', () => {
    expect(albumViewerItems([photo('a'), { ...photo('b'), thumb: null, full: null }]).map((p) => p.id)).toEqual(['a']);
  });
});

describe('/dashboard/photos/albums', () => {
  it('closed without native_photos — nothing is fetched', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const host = await mount();
    expect(host.textContent).toContain(he.albums.off);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists albums and links each to ?album=, not to a storage URL', async () => {
    flags = { native_photos: true };
    const fetchMock = vi.fn(async (_url: string) => json({ configured: true, by: 'week', nextCursor: null, albums: [
      { key: 'week:2026-11-15', kind: 'week', title: 'שבוע 15.11', from: '2026-11-15', to: '2026-11-21', count: 42, covers: ['https://signed/c1'] },
    ] }));
    vi.stubGlobal('fetch', fetchMock);
    const host = await mount();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/photos/albums?by=week');
    const links = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('?by=week&album=week%3A2026-11-15');
    expect(links.some((h) => h?.startsWith('http'))).toBe(false);
    expect(host.textContent).toContain('42 תמונות');
  });

  it('an album opens its photos and a tap opens the in-page viewer with no save/share', async () => {
    flags = { native_photos: true };
    search = new URLSearchParams('album=week:2026-11-15');
    const fetchMock = vi.fn(async (_url: string) => json({ album: { key: 'week:2026-11-15', kind: 'week', title: 'שבוע', from: '2026-11-15', to: '2026-11-21', count: 2 }, photos: [photo('p1'), photo('p2')], nextOffset: null }));
    vi.stubGlobal('fetch', fetchMock);
    const open = vi.spyOn(window, 'open');
    const host = await mount();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/photos/albums/photos?key=week%3A2026-11-15');
    const tiles = host.querySelectorAll<HTMLButtonElement>('ul button');
    expect(tiles.length).toBe(2);
    await act(async () => { tiles[1].click(); });
    expect(document.querySelector('img[src="https://signed/p2@f"]')).not.toBeNull();
    expect(document.querySelector('a[download]')).toBeNull();
    expect(document.body.textContent).not.toContain(he.photosPage.share);
    expect(open).not.toHaveBeenCalled();
  });

  it('a 404 album says so', async () => {
    flags = { native_photos: true };
    search = new URLSearchParams('album=event:nope');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Not found' }, 404)));
    const host = await mount();
    expect(host.textContent).toContain(he.albums.notFound);
  });
});
