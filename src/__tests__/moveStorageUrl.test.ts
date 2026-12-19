import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentStorageUrl } from '@/lib/move/storage-url';

// Reported 19.12: every partner tile on /dashboard/benefits showed its alt text, because
// club_perks.image_url still held the Tokyo host after the move to Frankfurt.
const TOKYO = 'https://njzldypndkicpsmdtyll.supabase.co';
const EU = 'https://zrrklhonqtzycayjdbor.supabase.co';
const PATH = '/storage/v1/object/public/perk-images/hoka-04eb2cec-c7f0-4b6a-919a-64009b7c2c47.png';

afterEach(() => vi.unstubAllEnvs());

describe('currentStorageUrl', () => {
  it('points a public Tokyo storage link at the connected project', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    expect(currentStorageUrl(`${TOKYO}${PATH}`)).toBe(`${EU}${PATH}`);
  });

  it('keeps the query string', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    expect(currentStorageUrl(`${TOKYO}${PATH}?v=2`)).toBe(`${EU}${PATH}?v=2`);
  });

  it('leaves a link already on the connected project alone', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    expect(currentStorageUrl(`${EU}${PATH}`)).toBe(`${EU}${PATH}`);
  });

  it('never rewrites a signed link (its token belongs to the old project)', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    const signed = `${TOKYO}/storage/v1/object/sign/run-chat/x.jpg?token=abc`;
    expect(currentStorageUrl(signed)).toBe(signed);
  });

  it('leaves other hosts, non-URLs and empty values alone', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    expect(currentStorageUrl('https://cdn.example.com/logo.png')).toBe('https://cdn.example.com/logo.png');
    expect(currentStorageUrl('not a url')).toBe('not a url');
    expect(currentStorageUrl(null)).toBeNull();
    expect(currentStorageUrl(undefined)).toBeUndefined();
    expect(currentStorageUrl('')).toBe('');
  });

  it('changes nothing while the app is still on the old project or has no URL', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', TOKYO);
    expect(currentStorageUrl(`${TOKYO}${PATH}`)).toBe(`${TOKYO}${PATH}`);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    expect(currentStorageUrl(`${TOKYO}${PATH}`)).toBe(`${TOKYO}${PATH}`);
  });
});
