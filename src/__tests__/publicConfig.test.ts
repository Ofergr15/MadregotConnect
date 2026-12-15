import { describe, it, expect } from 'vitest';
import { buildPublicConfig, isPublicKey, safeUpdateUrl } from '@/lib/public-config';

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role: string) => `${b64({ alg: 'HS256' })}.${b64({ role })}.sig`;

describe('isPublicKey', () => {
  it('accepts an anon JWT and a publishable key', () => {
    expect(isPublicKey(jwt('anon'))).toBe(true);
    expect(isPublicKey('sb_publishable_abc')).toBe(true);
  });
  it('refuses a service-role JWT, a secret key, junk and empty', () => {
    expect(isPublicKey(jwt('service_role'))).toBe(false);
    expect(isPublicKey('sb_secret_abc')).toBe(false);
    expect(isPublicKey('not-a-jwt')).toBe(false);
    expect(isPublicKey('a.b.c')).toBe(false);
    expect(isPublicKey(`${b64({})}.${b64({ role: 5 })}.sig`)).toBe(false);
    expect(isPublicKey('')).toBe(false);
  });
});

describe('safeUpdateUrl', () => {
  it('keeps an App Store / TestFlight https link', () => {
    expect(safeUpdateUrl('https://apps.apple.com/app/id1')).toBe('https://apps.apple.com/app/id1');
    expect(safeUpdateUrl(' https://testflight.apple.com/join/x ')).toBe('https://testflight.apple.com/join/x');
  });
  it.each([
    ['http', 'http://apps.apple.com/app/id1'],
    ['other host', 'https://evil.example/app'],
    ['look-alike host', 'https://apps.apple.com.evil.example/'],
    ['credentials', 'https://u:p@apps.apple.com/x'],
    ['port', 'https://apps.apple.com:8443/x'],
    ['not a url', 'apps.apple.com'],
    ['blank', '  '],
    ['undefined', undefined],
  ])('returns null for %s', (_l, v) => {
    expect(safeUpdateUrl(v as string | undefined)).toBeNull();
  });
});

describe('buildPublicConfig', () => {
  const base = { NEXT_PUBLIC_SUPABASE_URL: ' https://x.supabase.co ', NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt('anon') };

  it('returns the trimmed coordinates only', () => {
    expect(buildPublicConfig(base)).toEqual({ supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: jwt('anon') });
  });
  it('is null when a coordinate is missing or the key is not public', () => {
    expect(buildPublicConfig({})).toBeNull();
    expect(buildPublicConfig({ ...base, NEXT_PUBLIC_SUPABASE_URL: '' })).toBeNull();
    expect(buildPublicConfig({ ...base, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt('service_role') })).toBeNull();
  });
  it('never carries other env values through', () => {
    const out = buildPublicConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'secret' });
    expect(JSON.stringify(out)).not.toContain('secret');
  });
  it('adds a well-formed min version and update link, drops malformed ones', () => {
    expect(buildPublicConfig({ ...base, NATIVE_MIN_APP_VERSION: '2.41.300', NATIVE_UPDATE_URL: 'https://apps.apple.com/app/id1' }))
      .toMatchObject({ minAppVersion: '2.41.300', updateUrl: 'https://apps.apple.com/app/id1' });
    const bad = buildPublicConfig({ ...base, NATIVE_MIN_APP_VERSION: 'latest', NATIVE_UPDATE_URL: 'https://evil.example' })!;
    expect(bad).not.toHaveProperty('minAppVersion');
    expect(bad).not.toHaveProperty('updateUrl');
  });
});
