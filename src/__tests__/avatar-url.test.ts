import { describe, expect, it } from 'vitest';
import { usableAvatarUrl } from '@/lib/avatar-url';

// Edge cases. The basics (null, empty, plain Strava/Google photos) are in avatarUrl.test.ts.

describe('usableAvatarUrl: photos that must be kept, unchanged', () => {
  it.each([
    ['a signed storage URL', 'https://example.supabase.co/storage/v1/object/sign/avatars/a1.jpg?token=x.y-z&t=1'],
    ['a URL with a fragment', 'https://cdn.example.com/a1.jpg#v2'],
    ['a URL with encoded Hebrew', 'https://cdn.example.com/%D7%A8%D7%A5.jpg'],
    ['an app-relative path', '/avatars/a1.png'],
    ['a local preview (blob)', 'blob:https://example.com/0000-1111'],
    ['an inline image (data)', 'data:image/png;base64,AAAA'],
  ])('%s', (_name, url) => {
    expect(usableAvatarUrl(url)).toBe(url);
  });

  it.each([
    ['Strava photo folder', 'https://example.cloudfront.net/pictures/athletes/1/2/3/large.jpg'],
    ['plural "athletes"', 'https://cdn.example.com/avatar/athletes/1.jpg'],
    ['plural "avatars"', 'https://cdn.example.com/avatars/athlete/1.jpg'],
    ['a file called athlete', 'https://cdn.example.com/avatar/athlete.png'],
    ['the same file name elsewhere', 'https://cdn.example.com/photos/large.png'],
  ])('does not mistake a near miss for the placeholder: %s', (_name, url) => {
    expect(usableAvatarUrl(url)).toBe(url);
  });
});

describe('usableAvatarUrl: no photo', () => {
  it.each([
    ['root-relative', '/avatar/athlete/large.png'],
    ['with a query string', 'https://www.example.com/avatar/athlete/large.png?v=3'],
    ['medium size, hashed name', 'https://example.cloudfront.net/assets/avatar/athlete/medium-0a1b2c.png'],
    ['another file type', 'https://example.cloudfront.net/assets/avatar/athlete/large.svg'],
  ])('drops the Strava placeholder: %s', (_name, url) => {
    expect(usableAvatarUrl(url)).toBeNull();
  });

  it.each([
    ['tab', '\t'],
    ['newline', '\n'],
    ['mixed', ' \r\n\t '],
    ['no-break space', '\u00a0'],
  ])('treats whitespace only as empty: %s', (_name, url) => {
    expect(usableAvatarUrl(url)).toBeNull();
  });
});
