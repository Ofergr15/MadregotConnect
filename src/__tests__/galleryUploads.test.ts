import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Task 221 — staff upload photos from the web into a gallery album (migration 371).
 * Staff write (multi-file, 640/1080 WebP re-encoded, no EXIF), any member reads, every link is a
 * signed URL on the private bucket, an unapplied migration is a 503.
 */

const STAFF = uid();
const EVENT = uid();
const SUNDAY = '2026-11-22';

const requireStaffCaller = vi.fn();
const requireMember = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: (r: Request) => requireStaffCaller(r),
  requireMember: (r: Request) => requireMember(r),
}));

let db: ReturnType<typeof createMemoryDb>;
const objects = new Map<string, { body: Buffer; contentType: string }>();
let failUploadAfter = Infinity;
const storage = {
  from: (bucket: string) => ({
    upload: async (path: string, body: Buffer, o: { contentType: string }) => {
      if (objects.size >= failUploadAfter) return { error: { message: 'boom' } };
      objects.set(`${bucket}/${path}`, { body, contentType: o.contentType });
      return { error: null };
    },
    remove: async (paths: string[]) => { for (const p of paths) objects.delete(`${bucket}/${p}`); return { error: null }; },
    createSignedUrls: async (paths: string[], s: number) => ({
      data: paths.map((p) => ({ path: p, signedUrl: `https://sb.test/storage/v1/object/sign/${bucket}/${p}?token=t&exp=${s}` })), error: null,
    }),
  }),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t), storage }) }));

const route = await import('@/app/api/photos/uploads/route');
const { checkGalleryFile, cleanAlbumKey } = await import('@/lib/photos/gallery-uploads');

let jpeg: Buffer;
beforeAll(async () => {
  jpeg = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#c33' } })
    .jpeg().withMetadata({ exif: { IFD0: { Artist: 'secret-gps-owner' } } }).toBuffer();
});

function seed(migrated = true) {
  db = createMemoryDb({
    schema: {
      ...(migrated ? { gallery_photos: ['id', 'album_key', 'path_640', 'path_1080', 'width', 'height', 'uploaded_by', 'created_at', 'deleted_at'] } : {}),
      events: ['id'],
    },
    defaults: { gallery_photos: () => ({ created_at: new Date().toISOString(), deleted_at: null }) },
  });
  db.tables.events.push({ id: EVENT });
  objects.clear();
  failUploadAfter = Infinity;
}
const asStaff = (ok = true) => requireStaffCaller.mockResolvedValue(ok
  ? { denied: null, caller: { athleteId: STAFF, isStaff: true } }
  : { denied: new Response('{}', { status: 403 }), caller: {} });
const asMember = (ok = true) => requireMember.mockResolvedValue(ok ? null : new Response('{}', { status: 401 }));

function upload(albumKey: string, files: Array<{ body: Buffer | string; type: string; name: string }>) {
  const form = new FormData();
  form.set('albumKey', albumKey);
  for (const f of files) form.append('files', new File([f.body as BlobPart], f.name, { type: f.type }));
  return route.POST(new Request('http://x/api/photos/uploads', { method: 'POST', body: form }));
}
const photo = (name = 'a.jpg') => ({ body: jpeg, type: 'image/jpeg', name });

beforeEach(() => { seed(); asStaff(); asMember(); });

describe('pure checks', () => {
  it('album keys are the albums route keys; files are images under the cap', () => {
    expect(cleanAlbumKey(`week:${SUNDAY}`)).toBe(`week:${SUNDAY}`);
    expect(cleanAlbumKey('week:2026-11-23')).toBeNull(); // a Monday is not a plan-week album
    expect(cleanAlbumKey(`event:${EVENT}`)).toBe(`event:${EVENT}`);
    expect(cleanAlbumKey('drive:abc')).toBeNull();
    expect(checkGalleryFile({ type: 'image/jpeg', size: 10 })).toEqual({ ok: true });
    expect(checkGalleryFile({ type: 'application/pdf', size: 10 })).toEqual({ ok: false, error: 'type' });
    expect(checkGalleryFile({ type: 'image/jpeg', size: 9 * 1024 * 1024 })).toEqual({ ok: false, error: 'size' });
  });
});

describe('POST /api/photos/uploads (staff, multi-file)', () => {
  it('stores 640 and 1080 WebP copies per photo, no original, no EXIF, and a row in the album', async () => {
    const res = await upload(`week:${SUNDAY}`, [photo('a.jpg'), photo('b.jpg')]);
    expect(res.status).toBe(201);
    const out = await res.json();
    expect(out.uploaded).toHaveLength(2);
    expect(out.failed).toEqual([]);
    expect(objects.size).toBe(4);
    for (const [key, o] of objects) {
      expect(key).toMatch(/^gallery-uploads\/[0-9a-f-]{36}@(640|1080)\.webp$/);
      expect(o.contentType).toBe('image/webp');
      const meta = await sharp(o.body).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1080);
    }
    expect(db.tables.gallery_photos.map((r) => r.album_key)).toEqual([`week:${SUNDAY}`, `week:${SUNDAY}`]);
    expect(db.tables.gallery_photos[0]).toMatchObject({ uploaded_by: STAFF, width: 1080, height: 720 });
  });

  it('a bad file fails alone; the rest of the batch lands', async () => {
    const out = await (await upload(`event:${EVENT}`, [photo(), { body: 'not an image', type: 'image/jpeg', name: 'x.jpg' }, { body: 'x', type: 'text/plain', name: 'y.txt' }])).json();
    expect(out.uploaded).toHaveLength(1);
    expect(out.failed).toEqual([{ name: 'x.jpg', error: 'decode' }, { name: 'y.txt', error: 'type' }]);
  });

  it('a storage failure mid-photo leaves nothing of it behind', async () => {
    failUploadAfter = 1;
    const res = await upload(`week:${SUNDAY}`, [photo()]);
    expect(res.status).toBe(422);
    expect(objects.size).toBe(0);
    expect(db.tables.gallery_photos).toHaveLength(0);
  });

  it('refuses non-staff, bad albums, an unknown event, too many files; 503 unmigrated', async () => {
    asStaff(false);
    expect((await upload(`week:${SUNDAY}`, [photo()])).status).toBe(403);
    asStaff();
    expect((await upload('week:2026-11-23', [photo()])).status).toBe(400);
    expect((await upload(`event:${uid()}`, [photo()])).status).toBe(404);
    expect((await upload(`week:${SUNDAY}`, Array.from({ length: 11 }, () => photo()))).status).toBe(413);
    seed(false);
    expect((await upload(`week:${SUNDAY}`, [photo()])).status).toBe(503);
  });
});

describe('GET /api/photos/uploads (member read)', () => {
  const get = (qs: string) => route.GET(new Request(`http://x/api/photos/uploads${qs}`));

  it('members get the album with signed links only — never a public URL', async () => {
    await upload(`week:${SUNDAY}`, [photo('a.jpg'), photo('b.jpg')]);
    const res = await get(`?album=week:${SUNDAY}`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const out = await res.json();
    expect(out.photos).toHaveLength(2);
    for (const p of out.photos) {
      expect(p.thumb).toMatch(/\/object\/sign\/gallery-uploads\/.+@640\.webp\?token=/);
      expect(p.full).toMatch(/@1080\.webp\?token=/);
    }
    expect(JSON.stringify(out)).not.toContain('/object/public/');
  });

  it('non-members are refused; deleted photos are gone; paging works', async () => {
    await upload(`week:${SUNDAY}`, [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')]);
    asMember(false);
    expect((await get(`?album=week:${SUNDAY}`)).status).toBe(401);
    asMember();
    const first = db.tables.gallery_photos[0].id;
    expect((await route.DELETE(new Request(`http://x/api/photos/uploads?id=${first}`, { method: 'DELETE' }))).status).toBe(200);
    const page = await (await get(`?album=week:${SUNDAY}&limit=1`)).json();
    expect(page.photos).toHaveLength(1);
    expect(page.photos[0].id).not.toBe(first);
    expect(page.nextOffset).toBe(1);
  });

  it('PATCH moves photos to another album (staff only)', async () => {
    await upload(`week:${SUNDAY}`, [photo()]);
    const id = db.tables.gallery_photos[0].id;
    const patch = (body: unknown) => route.PATCH(new Request('http://x/api/photos/uploads', { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
    expect(await (await patch({ ids: [id], albumKey: `event:${EVENT}` })).json()).toMatchObject({ ok: true, moved: 1 });
    expect(db.tables.gallery_photos[0].album_key).toBe(`event:${EVENT}`);
    asStaff(false);
    expect((await patch({ ids: [id], albumKey: `week:${SUNDAY}` })).status).toBe(403);
  });
});
