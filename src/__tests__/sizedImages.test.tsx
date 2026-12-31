// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageConfigDefault } from 'next/dist/shared/lib/image-config';
import { hasRemoteMatch } from 'next/dist/shared/lib/match-remote-pattern';
import { FeedAvatar } from '@/components/FeedAvatar';
import { SizedImg } from '@/components/SizedImg';
import { displayImageUrl } from '@/lib/images/variants';
import nextConfig from '../../next.config.mjs';
import { SUPABASE_IMAGE_HOSTS } from '@/lib/images/supabase-hosts.mjs';

/**
 * Q-046: feed photos and avatars download a copy near their drawn size, and phones keep it.
 * Order: the stored WebP variant → Next's optimizer (older public uploads) → the original.
 */
const HOST = 'zrrklhonqtzycayjdbor.supabase.co'; // production (lib/images/supabase-hosts.mjs)
const PUB = `https://${HOST}/storage/v1/object/public`;
const SIGNED = `https://${HOST}/storage/v1/object/sign/gallery-uploads/a.webp?token=t`;
const FOREIGN = 'https://someoneelse.supabase.co/storage/v1/object/public/avatars/a1.jpg?v=3';
const OLD = `${PUB}/avatars/a1.jpg?v=3`;
const MARKED = `${PUB}/avatars/a1.jpg?v=3&sz=128-512`;
const STRAVA = 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/1/large.jpg';

const optimized = (url: string, w: number) => `/_next/image?url=${encodeURIComponent(url)}&w=${w}&q=75`;

afterEach(cleanup);

describe('displayImageUrl', () => {
  it('a stored variant wins; no optimizer involved', () => {
    expect(displayImageUrl(MARKED, 34)).toBe(`${PUB}/avatars/sized/a1@128.webp?v=3`);
  });

  it('an older public upload goes through the optimizer, keeping its cache-bust', () => {
    expect(displayImageUrl(OLD, 34)).toBe(optimized(OLD, 128));
    expect(displayImageUrl(OLD, 390)).toBe(optimized(OLD, 828));
    expect(displayImageUrl(OLD, 2000)).toBe(optimized(OLD, 1080));
  });

  it('asks only for widths and a quality the optimizer accepts (anything else is a 400)', () => {
    const allowed: number[] = [...imageConfigDefault.imageSizes, ...imageConfigDefault.deviceSizes];
    for (let px = 1; px <= 1200; px += 7) {
      const q = new URL(displayImageUrl(OLD, px)!, 'https://app.test').searchParams;
      expect(allowed).toContain(Number(q.get('w')));
      expect(imageConfigDefault.qualities).toContain(Number(q.get('q')));
    }
  });

  it.each([
    ['a signed link', SIGNED],
    ['a Strava avatar', STRAVA],
    ['a local preview', 'blob:https://app.test/1'],
    ['an app asset', '/images/logo.png'],
    ['HEIC', `${PUB}/feed-media/a1/p.heic`],
    ['an animation', `${PUB}/avatars/a1.gif?v=1`],
    ['a look-alike host', `https://${HOST}.evil.test/storage/v1/object/public/x/y.jpg`],
    ['another Supabase project (Q-190: the optimizer would refuse it)', FOREIGN],
  ])('%s is left as it is', (_name, url) => {
    expect(displayImageUrl(url, 34)).toBe(url);
  });

  it('no photo stays no photo', () => {
    expect(displayImageUrl(null, 34)).toBeNull();
  });
});

describe('SizedImg', () => {
  const img = (c: HTMLElement) => c.querySelector('img')!;

  it('falls back to the original once, and only then tells the caller', () => {
    const onError = vi.fn();
    const { container } = render(<SizedImg src={OLD} px={34} onError={onError} />);
    expect(img(container).getAttribute('src')).toBe(optimized(OLD, 128));
    fireEvent.error(img(container));
    expect(img(container).getAttribute('src')).toBe(OLD);
    expect(onError).not.toHaveBeenCalled();
    fireEvent.error(img(container));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('a new photo tries its small copy again', () => {
    const { container, rerender } = render(<SizedImg src={OLD} px={34} />);
    fireEvent.error(img(container));
    const next = `${PUB}/avatars/a1.jpg?v=4`;
    rerender(<SizedImg src={next} px={34} />);
    expect(img(container).getAttribute('src')).toBe(optimized(next, 128));
  });

  it('FeedAvatar: a failed thumbnail shows the original, initials only when that fails too', () => {
    const { container } = render(<FeedAvatar name="Tal Bo" url={MARKED} />);
    expect(img(container).getAttribute('src')).toBe(`${PUB}/avatars/sized/a1@128.webp?v=3`);
    fireEvent.error(img(container));
    expect(img(container).getAttribute('src')).toBe(MARKED);
    fireEvent.error(img(container));
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('TB');
  });
});

describe('next.config images', () => {
  type Images = { minimumCacheTTL: number; remotePatterns: Parameters<typeof hasRemoteMatch>[1] };
  const images = (nextConfig as unknown as { images: Images }).images;

  it('Q-190: a resized copy is kept for 5 minutes, not 31 days', () => {
    expect(images.minimumCacheTTL).toBe(300);
  });

  it('the optimizer takes public objects only: a signed (private) photo is refused', () => {
    expect(hasRemoteMatch([], images.remotePatterns, new URL(OLD))).toBe(true);
    expect(hasRemoteMatch([], images.remotePatterns, new URL(SIGNED))).toBe(false);
  });

  it('Q-190: exactly our two Supabase projects, public objects only, no wildcard host', () => {
    const patterns = images.remotePatterns as Array<{ protocol?: string; hostname: string; pathname?: string }>;
    expect(patterns.map((p) => p.hostname).sort()).toEqual(['rtcgklespcwvxashhamh.supabase.co', 'zrrklhonqtzycayjdbor.supabase.co']);
    expect([...SUPABASE_IMAGE_HOSTS].sort()).toEqual(patterns.map((p) => p.hostname).sort());
    for (const p of patterns) {
      expect(p.hostname).not.toContain('*');
      expect(p.protocol).toBe('https');
      expect(p.pathname).toBe('/storage/v1/object/public/**');
    }
    expect(hasRemoteMatch([], images.remotePatterns, new URL(FOREIGN))).toBe(false);
    expect(hasRemoteMatch([], images.remotePatterns, new URL(`http://${HOST}/storage/v1/object/public/avatars/a1.jpg`))).toBe(false);
    expect(hasRemoteMatch([], images.remotePatterns, new URL('https://rtcgklespcwvxashhamh.supabase.co/storage/v1/object/public/feed-media/a/p.jpg'))).toBe(true);
  });
});

describe('uploads whose URL never changes content are cached for a year', () => {
  it.each([
    'src/app/api/athletes/avatar/route.ts',
    'src/app/api/feed/media/route.ts',
    'src/app/api/events/images/route.ts',
    'src/app/api/admin/birthdays/photo/route.ts',
    'src/app/api/admin/hero-photo/route.ts',
    'src/app/api/admin/badges/icon/route.ts',
    'src/app/api/admin/notifications/image/route.ts',
    'src/app/api/admin/perks/image/route.ts',
    'src/app/api/admin/store/products/image/route.ts',
    'src/lib/quality-session/album-fetch.ts',
    'src/lib/images/variants-server.ts',
  ])('%s', (file) => {
    const uploads = readFileSync(file, 'utf8').match(/\.upload\([^\n]*contentType[^\n]*/g) ?? [];
    expect(uploads.length).toBeGreaterThan(0);
    for (const u of uploads) expect(u).toContain('cacheControl: IMMUTABLE_CACHE_SECONDS');
  });

  it.each(['src/lib/run-chat/run-artifacts.ts', 'src/app/api/plans/[planId]/clipboards/route.ts'])(
    '%s overwrites the same URL, so it must not be',
    (file) => expect(readFileSync(file, 'utf8')).not.toContain('IMMUTABLE_CACHE_SECONDS'),
  );
});
