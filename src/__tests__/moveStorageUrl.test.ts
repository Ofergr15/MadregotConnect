import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentStorageUrl, installStorageLinkRewrite, rewriteOldStorageLinks } from '@/lib/move/storage-url';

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

describe('rewriteOldStorageLinks', () => {
  it('rewrites links anywhere in a response body, including inside longer text', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    const body = {
      perks: [{ id: 'p1', imageUrl: `${TOKYO}${PATH}` }],
      author: { avatarUrl: `${TOKYO}/storage/v1/object/public/avatars/a.jpg?v=3` },
      text: `look ${TOKYO}/storage/v1/object/public/feed-media/x.jpg and ${TOKYO}/storage/v1/object/public/feed-media/y.jpg`,
      count: 3,
      ok: true,
      none: null,
    };
    expect(rewriteOldStorageLinks(body)).toEqual({
      perks: [{ id: 'p1', imageUrl: `${EU}${PATH}` }],
      author: { avatarUrl: `${EU}/storage/v1/object/public/avatars/a.jpg?v=3` },
      text: `look ${EU}/storage/v1/object/public/feed-media/x.jpg and ${EU}/storage/v1/object/public/feed-media/y.jpg`,
      count: 3,
      ok: true,
      none: null,
    });
  });

  it('hands back the same object when nothing needed a change, and never mutates the input', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    const clean = { a: [{ url: `${EU}${PATH}` }], b: 'x' };
    expect(rewriteOldStorageLinks(clean)).toBe(clean);
    const dirty = { a: [{ url: `${TOKYO}${PATH}` }], b: { c: 1 } };
    const out = rewriteOldStorageLinks(dirty);
    expect(dirty.a[0].url).toBe(`${TOKYO}${PATH}`);
    expect(out.b).toBe(dirty.b);
  });

  it('leaves signed links and class instances alone', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    const signed = `${TOKYO}/storage/v1/object/sign/run-chat/x.jpg?token=abc`;
    const when = new Date(0);
    const body = { signed, when };
    expect(rewriteOldStorageLinks(body)).toBe(body);
  });
});

describe('installStorageLinkRewrite', () => {
  it('rewrites what Response.json and NextResponse.json send, and undoes cleanly', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU);
    const original = Response.json;
    const undo = installStorageLinkRewrite();
    try {
      const res = Response.json({ imageUrl: `${TOKYO}${PATH}` }, { status: 201 });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ imageUrl: `${EU}${PATH}` });
      const { NextResponse } = await import('next/server');
      const next = NextResponse.json({ perks: [{ imageUrl: `${TOKYO}${PATH}` }] });
      expect(await next.json()).toEqual({ perks: [{ imageUrl: `${EU}${PATH}` }] });
      expect(installStorageLinkRewrite()).toBeTypeOf('function');
    } finally {
      undo();
    }
    expect(Response.json).toBe(original);
  });
});
