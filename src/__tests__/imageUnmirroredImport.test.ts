// native#320: /_next/image answered 502 for one image at three widths (18.12). Session photos
// pulled into feed-media (lib/quality-session/album-fetch) have no sized variant and are already
// a 1600 px JPEG; they now load as they are, never through the optimizer.
import { describe, expect, it } from 'vitest';
import { displayImageUrl, isUnmirroredImport } from '@/lib/images/variants';
import { mediaPath } from '@/lib/quality-session/album-fetch';

const PUB = 'https://zrrklhonqtzycayjdbor.supabase.co/storage/v1/object/public';
const athlete = '0b5c2a8e-2d1f-4c55-9a43-3f1f6f0e9a11';

describe('session-photo imports skip the optimizer', () => {
  it.each([
    ['the club session folder (random name)', mediaPath('club/session-photos/2026-12-18', null)],
    ['the club session folder (stable key)', mediaPath('club/session-photos/2026-12-18', 'drive:1AbC')],
    ['a member\'s re-importable album pull', mediaPath(athlete, 'album:https://photos.example/x')],
  ])('%s', (_name, path) => {
    const url = `${PUB}/feed-media/${path}`;
    expect(isUnmirroredImport(url)).toBe(true);
    for (const px of [34, 200, 390, 2000]) expect(displayImageUrl(url, px)).toBe(url);
  });

  it('a query string does not change it', () => {
    const url = `${PUB}/feed-media/${mediaPath(athlete, 'drive:9')}?v=1`;
    expect(displayImageUrl(url, 200)).toBe(url);
  });
});

describe('everything else is as before', () => {
  it('a member\'s own feed upload (random uuid, no variant yet) still goes through the optimizer', () => {
    const url = `${PUB}/feed-media/${athlete}/${crypto.randomUUID()}.jpg`;
    expect(isUnmirroredImport(url)).toBe(false);
    expect(displayImageUrl(url, 200)).toMatch(/^\/_next\/image\?url=/);
  });

  it('an avatar named like an import, outside feed-media, is not an import', () => {
    const url = `${PUB}/avatars/import-${'a'.repeat(32)}.jpg`;
    expect(isUnmirroredImport(url)).toBe(false);
  });

  it('a stored variant still wins for a normal upload', () => {
    const url = `${PUB}/feed-media/${athlete}/p.jpg?sz=640-1080`;
    expect(displayImageUrl(url, 200)).toBe(`${PUB}/feed-media/${athlete}/sized/p@640.webp`);
  });

  it('no photo stays no photo', () => {
    expect(displayImageUrl(null, 34)).toBeNull();
    expect(displayImageUrl('', 34)).toBe('');
  });
});
