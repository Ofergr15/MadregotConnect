import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireMember, requireStaffCaller } from '@/lib/auth/self-or-staff';
import { clampLimit, pageOffset } from '@/lib/photos/albums';
import {
  GALLERY_MAX_FILES, GALLERY_PAGE_DEFAULT, GALLERY_PAGE_MAX, checkGalleryFile, cleanAlbumKey, galleryUnmigrated,
} from '@/lib/photos/gallery-uploads';
import { signGalleryPaths, storeGalleryPhoto } from '@/lib/photos/gallery-uploads-server';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRIVATE = { 'Cache-Control': 'private, no-store' };
const UNMIGRATED = () => NextResponse.json({ error: 'gallery uploads not migrated yet (371)', migrated: false, code: 'unavailable' }, { status: 503 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Db = ReturnType<typeof createServerClient>;

/** An event album must name a real event; a week album is valid by its key alone. */
async function albumExists(db: Db, key: string): Promise<boolean> {
  if (!key.startsWith('event:')) return true;
  const id = key.slice('event:'.length);
  if (!UUID.test(id)) return false;
  const { data } = await db.from('events').select('id').eq('id', id).maybeSingle();
  return !!data;
}

async function staffWriter(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  if (caller.viewingAsBy) return { denied: NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 }) };
  return { denied: null, caller };
}

/**
 * Gallery uploads (task 221, migration 371) — photos staff add from the web, into an album of
 * /api/photos/albums (`week:<Sunday>` | `event:<id>`).
 *
 * POST  multipart { albumKey, files (1–10) }        → { uploaded: [{ id, width, height }], failed: [{ name, error }] }   staff
 * GET   ?album=<key>&offset=&limit=                 → { album, photos: [{ id, width, height, thumb, full }], nextOffset } any member
 * PATCH { ids: [...], albumKey }                    → { ok, moved }   staff — move photos to another album
 * DELETE ?id=                                       → { ok }          staff — soft delete
 *
 * Reads are member-only and every link is a 10-minute signed URL on a PRIVATE bucket; nothing is
 * ever public. Only re-encoded WebP copies are stored (no EXIF/GPS). 503 while 371 is unapplied.
 */
export async function POST(request: Request) {
  const w = await staffWriter(request);
  if (w.denied) return w.denied;
  try {
    const form = await request.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: 'multipart form required', code: 'bad_request' }, { status: 400 });
    const albumKey = cleanAlbumKey(form.get('albumKey'));
    if (!albumKey) return NextResponse.json({ error: 'invalid albumKey', code: 'bad_request' }, { status: 400 });
    const files = form.getAll('files').filter((f): f is File => typeof f === 'object' && f !== null && 'arrayBuffer' in f);
    if (!files.length) return NextResponse.json({ error: 'no files', code: 'bad_request' }, { status: 400 });
    if (files.length > GALLERY_MAX_FILES) return NextResponse.json({ error: `at most ${GALLERY_MAX_FILES} files per request`, code: 'payload_too_large' }, { status: 413 });

    const db = createServerClient();
    const probe = await db.from('gallery_photos').select('id').limit(1);
    if (galleryUnmigrated(probe.error)) return UNMIGRATED();
    if (!(await albumExists(db, albumKey))) return NextResponse.json({ error: 'album not found', code: 'not_found' }, { status: 404 });

    const uploaded: Array<{ id: string; width: number | null; height: number | null }> = [];
    const failed: Array<{ name: string; error: string }> = [];
    // One at a time: sharp holds a decoded 12 MP photo in memory per file.
    for (const f of files) {
      const check = checkGalleryFile(f);
      if (!check.ok) { failed.push({ name: f.name, error: check.error }); continue; }
      const stored = await storeGalleryPhoto(db, Buffer.from(await f.arrayBuffer()));
      if (!stored) { failed.push({ name: f.name, error: 'decode' }); continue; }
      const { error } = await db.from('gallery_photos').insert({
        id: stored.id, album_key: albumKey, path_640: stored.paths[0], path_1080: stored.paths[1],
        width: stored.width, height: stored.height, uploaded_by: w.caller.athleteId,
      });
      if (error) {
        await db.storage.from('gallery-uploads').remove(stored.paths).catch(() => undefined);
        failed.push({ name: f.name, error: 'save' });
        continue;
      }
      uploaded.push({ id: stored.id, width: stored.width, height: stored.height });
    }
    return NextResponse.json({ albumKey, uploaded, failed }, { status: uploaded.length ? 201 : 422, headers: PRIVATE });
  } catch (err) {
    console.error('POST /api/photos/uploads failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function GET(request: Request) {
  const denied = await requireMember(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  const album = cleanAlbumKey(q.get('album'));
  if (!album) return NextResponse.json({ error: 'invalid album key', code: 'bad_request' }, { status: 400 });
  const limit = clampLimit(q.get('limit'), GALLERY_PAGE_DEFAULT, GALLERY_PAGE_MAX);
  try {
    const db = createServerClient();
    const { data, error } = await db.from('gallery_photos').select('id, path_640, path_1080, width, height, created_at')
      .eq('album_key', album).is('deleted_at', null).order('created_at').order('id').limit(2000);
    if (galleryUnmigrated(error)) return UNMIGRATED();
    if (error) return NextResponse.json(internalErrorBody(), { status: 500 });
    const rows = (data || []) as Array<{ id: string; path_640: string; path_1080: string; width: number | null; height: number | null }>;
    const page = pageOffset(rows, q.get('offset'), limit);
    const signed = await signGalleryPaths(db, page.items.flatMap((r) => [r.path_640, r.path_1080]));
    return NextResponse.json({
      album,
      photos: page.items.map((r) => ({
        id: r.id, width: r.width, height: r.height,
        thumb: signed.get(r.path_640) ?? null, full: signed.get(r.path_1080) ?? null,
      })),
      nextOffset: page.nextOffset,
    }, { headers: PRIVATE });
  } catch (err) {
    console.error('GET /api/photos/uploads failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const w = await staffWriter(request);
  if (w.denied) return w.denied;
  try {
    const body = await request.json().catch(() => null) as { ids?: unknown; albumKey?: unknown } | null;
    const albumKey = cleanAlbumKey(body?.albumKey);
    const ids = Array.isArray(body?.ids) ? (body!.ids as unknown[]).filter((x): x is string => typeof x === 'string' && UUID.test(x)) : [];
    if (!albumKey || !ids.length || ids.length > 200) return NextResponse.json({ error: 'ids (1–200) and albumKey required', code: 'bad_request' }, { status: 400 });
    const db = createServerClient();
    if (!(await albumExists(db, albumKey))) return NextResponse.json({ error: 'album not found', code: 'not_found' }, { status: 404 });
    const { data, error } = await db.from('gallery_photos').update({ album_key: albumKey }).in('id', ids).is('deleted_at', null).select('id');
    if (galleryUnmigrated(error)) return UNMIGRATED();
    if (error) return NextResponse.json(internalErrorBody(), { status: 500 });
    return NextResponse.json({ ok: true, albumKey, moved: data?.length ?? 0 });
  } catch (err) {
    console.error('PATCH /api/photos/uploads failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const w = await staffWriter(request);
  if (w.denied) return w.denied;
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!UUID.test(id)) return NextResponse.json({ error: 'invalid id', code: 'bad_request' }, { status: 400 });
  try {
    const db = createServerClient();
    const { data, error } = await db.from('gallery_photos').update({ deleted_at: new Date().toISOString() })
      .eq('id', id).is('deleted_at', null).select('id');
    if (galleryUnmigrated(error)) return UNMIGRATED();
    if (error) return NextResponse.json(internalErrorBody(), { status: 500 });
    if (!data?.length) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/photos/uploads failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
