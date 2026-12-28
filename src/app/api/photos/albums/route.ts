/**
 * GET /api/photos/albums?by=week|event&cursor=&limit= — the photo gallery's albums (task 183):
 * the club's Drive photo folders grouped per club week (plan week, Sunday) or per event, newest
 * first, keyset-paged. Each album carries up to three signed thumbnail covers (our mirrored copy
 * where there is one, else a signed Drive link — both expire). Any verified member;
 * a test-account caller (App Review) gets no albums.
 *
 * → { configured, by, albums: [{ key, kind, title, from, to, count, folderIds, covers, eventId? }], nextCursor }
 * Open an album with /api/photos/albums/photos?key=<key>.
 */
import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isTestCaller } from '@/lib/athletes/test-caller-scope';
import { youthTaggedPhotoIds, withoutYouthTagged } from '@/lib/photos/youth-guard';
import { createServerClient } from '@/lib/supabase/server';
import { THUMB, listPhotoFolders, signedImageUrl } from '@/lib/photos/drive-browse';
import { mirroredUrls } from '@/lib/photos/mirror';
import {
  ALBUMS_PAGE_DEFAULT, ALBUMS_PAGE_MAX, clampLimit, eventAlbums, pageAlbums, weekAlbums, type ClubEvent,
} from '@/lib/photos/albums';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRIVATE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const { searchParams } = new URL(request.url);
  const by = searchParams.get('by') || 'week';
  if (by !== 'week' && by !== 'event') return NextResponse.json({ error: 'by must be week or event', code: 'bad_request' }, { status: 400 });
  const limit = clampLimit(searchParams.get('limit'), ALBUMS_PAGE_DEFAULT, ALBUMS_PAGE_MAX);
  try {
    // R22 (narrowing only): club albums are real members' faces. A test-account or U21 youth
    // caller gets none, the same as photos/browse (isTestCaller): "no albums yet", same shape.
    const db = createServerClient();
    if (await isTestCaller(db, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser })) return NextResponse.json({ configured: true, by, albums: [], nextCursor: null }, { headers: PRIVATE });
    const folders = await listPhotoFolders();
    if (!folders) return NextResponse.json({ configured: false, by, albums: [], nextCursor: null }, { headers: PRIVATE });

    let albums;
    if (by === 'week') {
      albums = weekAlbums(folders);
    } else {
      const dates = folders.map((f) => f.date).filter(Boolean).sort();
      let events: ClubEvent[] = [];
      if (dates.length) {
        const { data, error } = await db.from('events').select('id, name, date, end_date')
          .lte('date', dates[dates.length - 1]).or(`end_date.gte.${dates[0]},and(end_date.is.null,date.gte.${dates[0]})`)
          .order('date', { ascending: false }).limit(1000);
        if (error) throw new Error(error.message);
        events = (data || []) as ClubEvent[];
      }
      albums = eventAlbums(folders, events);
    }

    const paged = pageAlbums(albums, searchParams.get('cursor'), limit);
    // R22: no cover a youth runner is tagged in, for a non-staff adult (lib/photos/youth-guard).
    const hidden = await youthTaggedPhotoIds(db, caller, paged.albums.flatMap((a) => a.coverIds));
    const page = { ...paged, albums: paged.albums.map((a) => ({ ...a, coverIds: withoutYouthTagged(a.coverIds, (id) => id, hidden) })) };
    const m = await mirroredUrls(page.albums.flatMap((a) => a.coverIds));
    return NextResponse.json({
      configured: true,
      by,
      albums: page.albums.map(({ coverIds, ...a }) => ({
        ...a,
        covers: coverIds.map((id) => m.thumb[id] ?? signedImageUrl(id, THUMB)).filter(Boolean),
        coverBlur: coverIds[0] ? m.lqip[coverIds[0]] ?? null : null,
      })),
      nextCursor: page.nextCursor,
    }, { headers: PRIVATE });
  } catch (error) {
    console.error('photos albums failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load albums', code: 'internal' }, { status: 500 });
  }
}
