import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The session's photos are copied to feed-media, a public bucket with permanent links. A photo a youth runner is
 * tagged in is not copied, and when the tags can't be read nothing is. Drive, Google and the bucket are faked; the
 * guard, the parsing and the copy are real. Synthetic ids only.
 */
const YOUTH = '00000000-0000-4000-8000-00000000a003';
const IDS = ['photoYouth01', 'photoAdult01', 'photoAdult02', 'photoAdult03'];
let image: Buffer;
let unread: string | null = null;
let db: ReturnType<typeof createMemoryDb>;
const fetched: string[] = [];
const stored: string[] = [];

vi.mock('@/lib/photos/drive-browse', () => ({
  FULL: 1600,
  fetchPhotoImage: async (id: string) => { fetched.push(id); return { body: new Uint8Array(image) }; },
}));
const { pullAlbumPhotos, pullDrivePhotos, mediaPath } = await import('@/lib/quality-session/album-fetch');
const { driveFolderImages, driveIdOfImage } = await import('@/lib/quality-session/album-import');
const { clearYouthCache } = await import('@/lib/youth/world');

const bucket = {
  upload: async (path: string) => { stored.push(path); return { error: null }; },
  getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn/${path}` } }),
};
const client = () => ({ from: db.client.from, storage: { from: () => bucket } }) as never;
const pull = (o: { max?: number; skip?: number } = {}, ids = IDS) => pullDrivePhotos(client(), ids, { prefix: 'p', max: 6, stableKeys: true, ...o });
const paths = (r: Awaited<ReturnType<typeof pull>>) => (r.ok ? r.media.map((m) => m.path) : r.error);
const drivePath = (id: string) => mediaPath('p', `drive:${id}`);

beforeEach(async () => {
  image ??= await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearYouthCache(); unread = null; fetched.length = 0; stored.length = 0;
  db = createMemoryDb({
    schema: { athletes: ['id', 'is_youth'], photo_tags: ['id', 'photo_id', 'athlete_id'] },
    fail: (q) => (q.table === unread ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push({ id: YOUTH, is_youth: true }, { id: 'adult', is_youth: false });
  db.tables.photo_tags.push({ id: 't1', photo_id: 'photoYouth01', athlete_id: YOUTH }, { id: 't2', photo_id: 'photoAdult01', athlete_id: 'adult' });
});

describe('the day\'s Drive folder', () => {
  it('a photo with a youth tagged in it is neither read nor stored; one with an adult is', async () => {
    expect(paths(await pull())).toEqual(IDS.slice(1).map(drivePath));
    expect(fetched).toEqual(IDS.slice(1));
    expect(stored).toHaveLength(3);
  });
  it('topping up a card counts only what could be copied: no photo twice, none lost', async () => {
    expect(paths(await pull({ max: 1 }))).toEqual([drivePath('photoAdult01')]);
    expect(paths(await pull({ max: 2, skip: 1 }))).toEqual(['photoAdult02', 'photoAdult03'].map(drivePath));
  });
  it.each(['photo_tags', 'athletes'])('%s could not be read: nothing is copied', async (table) => {
    unread = table;
    expect(paths(await pull())).toBe('tags-unread');
    expect([...fetched, ...stored]).toEqual([]);
  });
  it('only tagged photos: no photos, no card', async () => {
    expect(paths(await pull({}, ['photoYouth01']))).toBe('no-photos');
  });
});

describe('a pasted link', () => {
  const google = (html: string) => vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('https://lh3.')) { fetched.push(url); return new Response(new Uint8Array(image), { headers: { 'content-type': 'image/jpeg' } }); }
    return new Response(html);
  });
  const grid = IDS.map((id) => `<div id="entry-${id}"><div class="flip-entry-title">${id}.jpg</div></div>`).join('');
  const link = (url: string) => pullAlbumPhotos(client(), url, { prefix: 'p', max: 6 });

  it('a Drive folder follows the same tags', async () => {
    google(grid);
    const out = await link('https://drive.google.com/drive/folders/folderAa001');
    expect(out.ok && out.media).toHaveLength(3);
    expect(fetched.join()).not.toContain('photoYouth01');
    unread = 'photo_tags'; fetched.length = 0;
    expect(await link('https://drive.google.com/drive/folders/folderAa001')).toEqual({ ok: false, error: 'tags-unread' });
    expect(fetched).toEqual([]);
  });
  it('a Google Photos album has no tags in the app and is copied as before', async () => {
    google(`"https://lh3.googleusercontent.com/pw/${'A'.repeat(40)}=w100"`);
    const out = await link('https://photos.app.goo.gl/x');
    expect(out.ok && out.media).toHaveLength(1);
  });
  it('the id comes back out of every image URL of a Drive folder', () => {
    expect(driveFolderImages(grid).map(driveIdOfImage)).toEqual(IDS);
    expect(driveIdOfImage(`https://lh3.googleusercontent.com/pw/${'A'.repeat(40)}=w1600-h1600`)).toBeNull();
  });
});
