// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FeedAvatar } from '@/components/FeedAvatar';
import { avatarObjectPaths, newAvatarPath } from '@/lib/images/avatar-paths';
import { displayImageUrl, sizedImageUrl } from '@/lib/images/variants';

/** Q-190: both avatar layouts (before and after the per-upload path) keep rendering. */
const BASE = 'https://zrrklhonqtzycayjdbor.supabase.co/storage/v1/object/public/avatars';
const OLD_MARKED = `${BASE}/a1.jpg?v=3&sz=128-512`;
const NEW_MARKED = `${BASE}/a1/0b9e7c1e-1111-4222-8333-444455556666.jpg?v=9&sz=128-512`;
const OLD_PLAIN = `${BASE}/a1.jpg?v=3`;
const NEW_PLAIN = `${BASE}/a1/0b9e7c1e-1111-4222-8333-444455556666.jpg?v=9`;

afterEach(cleanup);

describe('readers draw both layouts', () => {
  it('an old-layout row picks its root sized/ variant', () => {
    expect(sizedImageUrl(OLD_MARKED, 34)).toBe(`${BASE}/sized/a1@128.webp?v=3`);
  });

  it('a new-layout row picks the variant inside the athlete folder', () => {
    expect(sizedImageUrl(NEW_MARKED, 34)).toBe(`${BASE}/a1/sized/0b9e7c1e-1111-4222-8333-444455556666@128.webp?v=9`);
    expect(sizedImageUrl(NEW_MARKED, 200)).toBe(`${BASE}/a1/sized/0b9e7c1e-1111-4222-8333-444455556666@512.webp?v=9`);
  });

  it.each([OLD_PLAIN, NEW_PLAIN])('an unmarked row of either layout goes through the optimizer (%s)', (url) => {
    expect(displayImageUrl(url, 34)).toBe(`/_next/image?url=${encodeURIComponent(url)}&w=128&q=75`);
  });

  it.each([
    [OLD_MARKED, `${BASE}/sized/a1@128.webp?v=3`],
    [NEW_MARKED, `${BASE}/a1/sized/0b9e7c1e-1111-4222-8333-444455556666@128.webp?v=9`],
  ])('FeedAvatar renders %s', (url, src) => {
    const { container } = render(<FeedAvatar name="Tal Bo" url={url} />);
    expect(container.querySelector('img')!.getAttribute('src')).toBe(src);
  });
});

describe('avatar paths', () => {
  it('a new path is <athlete>/<unique>.<ext>', () => {
    expect(newAvatarPath('a1', 'Me.PNG', 'u')).toBe('a1/u.png');
    expect(newAvatarPath('a1', 'noext', 'u')).toBe('a1/u.jpg');
    expect(newAvatarPath('a1', 'x.verylongext', 'u')).toBe('a1/u.jpg');
  });

  it('maps both layouts to the original and its variants', () => {
    expect(avatarObjectPaths(OLD_PLAIN, `${BASE}/a1/x.jpg`, 'a1')).toEqual(['a1.jpg', 'sized/a1@128.webp', 'sized/a1@512.webp']);
    expect(avatarObjectPaths(NEW_PLAIN, `${BASE}/a1/x.jpg`, 'a1')).toEqual([
      'a1/0b9e7c1e-1111-4222-8333-444455556666.jpg',
      'a1/sized/0b9e7c1e-1111-4222-8333-444455556666@128.webp',
      'a1/sized/0b9e7c1e-1111-4222-8333-444455556666@512.webp',
    ]);
  });

  it.each([
    ['not a URL', 'nope'],
    ['a nested path', `${BASE}/a1/sized/x@128.webp`],
    ['the athlete folder itself', `${BASE}/a1/`],
    ['a different origin', OLD_PLAIN.replace('zrrklhonqtzycayjdbor', 'rtcgklespcwvxashhamh')],
  ])('nothing for %s', (_n, url) => {
    expect(avatarObjectPaths(url, `${BASE}/a1/x.jpg`, 'a1')).toEqual([]);
  });
});
