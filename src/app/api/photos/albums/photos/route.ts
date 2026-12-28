/**
 * GET /api/photos/albums/photos?key=week:YYYY-MM-DD|event:<id>&offset=&limit= — one album's
 * photos (task 183), across all its Drive folders, in the order they were shot, offset-paged.
 * Each photo: signed thumbnail + full-size link (mirrored copy first, else signed Drive link),
 * its blurred stand-in, its size. Any verified member;
 * a test-account caller (App Review) gets 404 for every album, as it lists none.
 *
 * → { album: { key, kind, title, from, to, count }, photos: [{ id, folderId, w, h, t, thumb, full, blur }], nextOffset }
 */
import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isTestCaller } from '@/lib/athletes/test-caller-scope';
import { youthTaggedPhotoIds, withoutYouthTagged } from '@/lib/photos/youth-guard';
import { createServerClient } from '@/lib/supabase/server';
import { FULL, THUMB, listFolderPhotos, listPhotoFolders, signedImageUrl } from '@/lib/photos/drive-browse';
import { mirroredUrls } from '@/lib/photos/mirror';
import { exifToIso } from '@/lib/photos/video-time';
import {
  ALBUM_PHOTOS_PAGE_DEFAULT, ALBUM_PHOTOS_PAGE_MAX, clampLimit, eventAlbums, pageOffset, parseAlbumKey, weekAlbums,
  type ClubEvent,
} from '@/lib/photos/albums';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRIVATE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const { searchParams } = new URL(request.url);
  const key = parseAlbumKey(searchParams.get('key'));
  if (!key) return NextResponse.json({ error: 'invalid album key', code: 'bad_request' }, { status: 400 });
  const limit = clampLimit(searchParams.get('limit'), ALBUM_PHOTOS_PAGE_DEFAULT, ALBUM_PHOTOS_PAGE_MAX);
  try {
    // R22 (narrowing only): a test-account or U21 youth caller has no albums (photos/albums answers
    // an empty list for them), so every key is not found, the way any unknown key is.
    const db = createServerClient();
    if (await isTestCaller(db, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser })) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    const folders = await listPhotoFolders();
    if (!folders) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

    let album;
    if (key.kind === 'week') {
      album = weekAlbums(folders).find((a) => a.key === `week:${key.value}`);
    } else {
      const { data, error } = await db.from('events').select('id, name, date, end_date').eq('id', key.value).maybeSingle();
      if (error && !/invalid input syntax/i.test(error.message)) throw new Error(error.message);
      album = data ? eventAlbums(folders, [data as ClubEvent])[0] : undefined;
    }
    if (!album) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

    const listed = await Promise.all(album.folderIds.map(async (id) => [id, await listFolderPhotos(id)] as const));
    const listedAll = listed.flatMap(([folderId, res]) => (res?.photos ?? []).map((p) => ({ ...p, folderId, t: exifToIso(p.at) })))
      // Shot order; a photo with no time goes after its folder's timed ones, by id for stability.
      .sort((a, b) => (a.t && b.t ? a.t.localeCompare(b.t) : a.t ? -1 : b.t ? 1 : 0) || a.id.localeCompare(b.id));
    // R22: a photo a youth runner is tagged in is not in a non-staff adult's grid (filtered before
    // paging, so offsets stay stable page to page).
    const all = withoutYouthTagged(listedAll, (p) => p.id, await youthTaggedPhotoIds(db, caller, listedAll.map((p) => p.id)));
    const page = pageOffset(all, searchParams.get('offset'), limit);
    const m = await mirroredUrls(page.items.map((p) => p.id));
    const { coverIds: _c, folderIds: _f, ...meta } = album;
    return NextResponse.json({
      album: meta,
      photos: page.items.map((p) => ({
        id: p.id, folderId: p.folderId, w: p.w, h: p.h, t: p.t,
        thumb: m.thumb[p.id] ?? signedImageUrl(p.id, THUMB),
        full: m.full[p.id] ?? signedImageUrl(p.id, FULL),
        blur: m.lqip[p.id] ?? null,
      })),
      nextOffset: page.nextOffset,
    }, { headers: PRIVATE });
  } catch (error) {
    console.error('photos album photos failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the album', code: 'internal' }, { status: 500 });
  }
}
