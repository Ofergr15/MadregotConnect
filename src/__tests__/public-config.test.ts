import { describe, it, expect } from 'vitest';
import { buildPublicConfig, isPublicKey, safeUpdateUrl } from '@/lib/public-config';

// Edge cases for lib/public-config; the basic accept/refuse cases are in publicConfig.test.ts.

const encode = (text: string) => Buffer.from(text).toString('base64url');
const jwtWith = (payload: unknown) => `${encode('{"alg":"HS256"}')}.${encode(JSON.stringify(payload))}.sig`;
const ANON = jwtWith({ role: 'anon' });

describe('isPublicKey: JWT edges', () => {
  it('decodes a base64url payload that uses both - and _', () => {
    const key = jwtWith({ role: 'anon', a: '>>>>>>', b: '??????' });
    const payload = key.split('.')[1];
    expect(payload).toMatch(/-/);
    expect(payload).toMatch(/_/);
    expect(isPublicKey(key)).toBe(true);
  });

  it.each([
    ['two segments', ANON.split('.').slice(0, 2).join('.')],
    ['four segments', `${ANON}.extra`],
    ['an empty payload', 'a..c'],
    ['a JSON null payload', jwtWith(null)],
    ['a JSON string payload', jwtWith('anon')],
    ['no role', jwtWith({ iss: 'supabase' })],
    ['a role array', jwtWith({ role: ['anon'] })],
    ['a differently cased role', jwtWith({ role: 'ANON' })],
    ['a signed-in user role', jwtWith({ role: 'authenticated' })],
  ])('refuses a key with %s', (_label, key) => {
    expect(isPublicKey(key)).toBe(false);
  });

  it('refuses a secret key even when the rest of it looks like an anon JWT', () => {
    expect(isPublicKey(`sb_secret_${ANON}`)).toBe(false);
  });

  it('matches the publishable prefix only at the start', () => {
    expect(isPublicKey('x_sb_publishable_abc')).toBe(false);
  });
});

describe('safeUpdateUrl: URL edges', () => {
  it('accepts the third Apple host and keeps path and query', () => {
    const link = 'https://itunes.apple.com/il/app/id1?mt=8';
    expect(safeUpdateUrl(link)).toBe(link);
  });

  it('normalises an upper-case host and the default port', () => {
    expect(safeUpdateUrl('HTTPS://APPS.APPLE.COM:443/app/id1')).toBe('https://apps.apple.com/app/id1');
  });

  it.each([
    ['a script URL', 'javascript:alert(1)'],
    ['the native store scheme', 'itms-apps://apps.apple.com/app/id1'],
    ['another Apple host', 'https://www.apple.com/app'],
    ['a subdomain of an allowed host', 'https://x.apps.apple.com/app'],
    ['a username only', 'https://user@apps.apple.com/app/id1'],
    ['an allowed host placed in the userinfo', 'https://apps.apple.com@evil.example/app'],
    ['an allowed host placed in the query', 'https://evil.example/?u=https://apps.apple.com/'],
    ['a trailing-dot host', 'https://apps.apple.com./app/id1'],
  ])('refuses %s', (_label, link) => {
    expect(safeUpdateUrl(link)).toBeNull();
  });
});

describe('buildPublicConfig: env edges', () => {
  const base = { NEXT_PUBLIC_SUPABASE_URL: 'https://demo.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON };
  const coordinates = { supabaseUrl: 'https://demo.supabase.co', supabaseAnonKey: ANON };

  it('trims the key before checking it', () => {
    expect(buildPublicConfig({ ...base, NEXT_PUBLIC_SUPABASE_ANON_KEY: `\n${ANON} ` })).toEqual(coordinates);
    expect(buildPublicConfig({ ...base, NEXT_PUBLIC_SUPABASE_ANON_KEY: ' sb_secret_abc' })).toBeNull();
  });

  it('accepts a publishable key', () => {
    expect(buildPublicConfig({ ...base, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_abc' })).toEqual({
      ...coordinates,
      supabaseAnonKey: 'sb_publishable_abc',
    });
  });

  it.each(['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'])('is null when %s is blank or unset', (name) => {
    expect(buildPublicConfig({ ...base, [name]: '   ' })).toBeNull();
    expect(buildPublicConfig({ ...base, [name]: undefined })).toBeNull();
  });

  it.each([
    ['2', '2'],
    ['2.41', '2.41'],
    ['1.2.3.4', '1.2.3.4'],
    [' 2.41.300\n', '2.41.300'],
    ['9999.0', '9999.0'],
  ])('keeps min version %j', (raw, kept) => {
    expect(buildPublicConfig({ ...base, NATIVE_MIN_APP_VERSION: raw })).toEqual({ ...coordinates, minAppVersion: kept });
  });

  it.each(['', '  ', 'v2.41', '2.', '.2', '2..1', '1.2.3.4.5', '12345', '2.41-beta', '2,41', '2.41\n2.42'])(
    'omits min version %j and still answers the coordinates',
    (raw) => {
      // toStrictEqual: the field is absent, not present as undefined.
      expect(buildPublicConfig({ ...base, NATIVE_MIN_APP_VERSION: raw })).toStrictEqual(coordinates);
    },
  );

  it('decides the min version and the update link independently', () => {
    const updateUrl = 'https://apps.apple.com/app/id1';
    expect(
      buildPublicConfig({ ...base, NATIVE_MIN_APP_VERSION: 'latest', NATIVE_UPDATE_URL: updateUrl }),
    ).toStrictEqual({ ...coordinates, updateUrl });
    expect(
      buildPublicConfig({ ...base, NATIVE_MIN_APP_VERSION: '2.41', NATIVE_UPDATE_URL: 'http://apps.apple.com/app/id1' }),
    ).toStrictEqual({ ...coordinates, minAppVersion: '2.41' });
  });
});
