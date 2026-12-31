import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { heroPhotoPath, heroPhotoUrl } from '@/lib/hero-photo/setting';

// GET /api/hero-photo (any member) and POST / DELETE /api/admin/hero-photo (admin only). Made-up pictures only.

const BASE = 'https://proj.supabase.co/storage/v1/object/public/feed-media/';
const OLD = `${BASE}hero/11111111-1111-4111-8111-111111111111.jpg`;

const h = vi.hoisted(() => ({
  caller: { isSuperUser: false, role: 'runner', roles: ['runner'] as string[], isStaff: false },
  denied: null as Response | null,
  value: null as string | null,
  readError: null as unknown,
  saveError: null as unknown,
  uploads: [] as Array<[string, Buffer, { contentType: string }]>,
  removed: [] as string[],
}));

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: h.denied, caller: h.caller }),
  requireMember: async () => h.denied,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: { from: () => ({
      upload: async (p: string, b: Buffer, o: { contentType: string }) => { h.uploads.push([p, b, o]); return { error: null }; },
      remove: async (p: string[]) => { h.removed.push(...p); return { error: null }; },
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/feed-media/${p}` } }),
    }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: h.value === null ? null : { value: h.value }, error: h.readError }) }) }),
      upsert: async (row: { value: string }) => { if (!h.saveError) h.value = row.value; return { error: h.saveError }; },
      delete: () => ({ eq: async () => { h.value = null; return { error: null }; } }),
    }),
  }),
}));

const { GET } = await import('@/app/api/hero-photo/route');
const { POST, DELETE } = await import('@/app/api/admin/hero-photo/route');

const get = () => GET(new Request('http://x/api/hero-photo'));
const del = () => DELETE(new Request('http://x/api/admin/hero-photo', { method: 'DELETE' }));
const send = (bytes: Uint8Array<ArrayBuffer>) => {
  const f = new FormData();
  f.set('file', new File([bytes], 'x.jpg', { type: 'image/jpeg' }));
  return POST(new Request('http://x/api/admin/hero-photo', { method: 'POST', body: f }));
};
const picture = async (width = 8, height = 8) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: '#0af' } })
  .withExif({ IFD0: { Copyright: 'sent-with-it' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '32/1 5/1 0/1' } }).jpeg().toBuffer());

beforeEach(() => {
  Object.assign(h, { caller: { isSuperUser: false, role: 'admin', roles: ['admin'], isStaff: true }, denied: null, value: null, readError: null, saveError: null, uploads: [], removed: [] });
});

describe('the top photo of מקצועי', () => {
  it('no session is refused; a runner, a coach and an academy coach cannot change it', async () => {
    h.denied = new Response('no', { status: 401 });
    expect([(await get()).status, (await send(await picture())).status, (await del()).status]).toEqual([401, 401, 401]);
    h.denied = null;
    h.value = OLD;
    for (const role of ['runner', 'coach', 'academy_coach']) {
      h.caller = { isSuperUser: false, role, roles: [role], isStaff: role !== 'runner' };
      expect([(await send(await picture())).status, (await del()).status]).toEqual([403, 403]);
    }
    expect([h.uploads.length, h.removed.length, h.value]).toEqual([0, 0, OLD]);
  });

  it('a member reads the photo, or null when none was set or the value is not ours; a failed read is an error, not "none"', async () => {
    h.caller = { isSuperUser: false, role: 'runner', roles: ['runner'], isStaff: false };
    expect(await (await get()).json()).toEqual({ url: null });
    h.value = OLD;
    expect(await (await get()).json()).toEqual({ url: OLD });
    h.value = 'https://evil.example/a.jpg';
    expect(await (await get()).json()).toEqual({ url: null });
    h.readError = { code: 'x' };
    expect((await get()).status).toBe(500);
  });

  it('is stored as our own JPEG with no metadata, at most 1600 wide, and the one before is deleted', async () => {
    h.value = OLD;
    const res = await send(await picture(3000, 1500));
    expect(res.status).toBe(200);
    const [path, stored, opts] = h.uploads[0];
    expect(path).toMatch(/^hero\/[0-9a-f-]{36}\.jpg$/);
    expect(opts.contentType).toBe('image/jpeg');
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['jpeg', 1600, 800, undefined]);
    expect((await res.json()).url).toBe(BASE + path);
    expect(h.value).toBe(BASE + path);
    expect(h.removed).toEqual([heroPhotoPath(OLD)]);
  });

  it('a file that is no photo, or is too heavy, changes nothing', async () => {
    h.value = OLD;
    expect((await send(new Uint8Array([1, 2, 3, 4]))).status).toBe(415);
    expect((await send(new Uint8Array(4 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await POST(new Request('http://x/api/admin/hero-photo', { method: 'POST', body: '{}' }))).status).toBe(400);
    expect([h.uploads.length, h.removed.length, h.value]).toEqual([0, 0, OLD]);
  });

  it('when the save fails the old photo stays, and the new file does not stay behind', async () => {
    h.value = OLD;
    h.saveError = { code: 'x' };
    expect((await send(await picture())).status).toBe(500);
    expect(h.value).toBe(OLD);
    expect(h.removed).toEqual([h.uploads[0][0]]);
  });

  it('removing it goes back to the app\'s own photo', async () => {
    h.value = OLD;
    expect(await (await del()).json()).toEqual({ url: null });
    expect([h.value, h.removed]).toEqual([null, [heroPhotoPath(OLD)]]);
  });

  it('only an object this feature made is served or deleted', () => {
    for (const bad of [null, '', 'x', `${BASE}a1/p.jpg`, `${BASE}hero/../a1/p.jpg`, OLD.replace('https', 'http'), OLD.replace('.jpg', '.svg')]) {
      expect(heroPhotoUrl(bad), String(bad)).toBeNull();
    }
    expect(heroPhotoUrl(OLD)).toBe(OLD);
  });
});
