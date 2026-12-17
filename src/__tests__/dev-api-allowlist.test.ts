import { describe, expect, it } from 'vitest';
import {
  DEV_API_ALLOWLIST,
  DEV_API_ALLOWLIST_FLAG,
  DEV_BRANCH,
  DEV_BRANCHES,
  DEV_SUPABASE_REF,
  isDevApiRequestAllowed,
  isDevSurface,
  pathMatches,
  supabaseRef,
} from '@/lib/dev-api-allowlist';

/**
 * Unit coverage for every export of lib/dev-api-allowlist.ts, synthetic env only.
 * The proxy wiring and the dev E2E are covered by devApiAllowlist.test.ts /
 * devAllowlistE2E.test.ts; this file pins the pure functions' edges.
 */

const DEV_URL = `https://${DEV_SUPABASE_REF}.supabase.co`;
const OTHER_URL = 'https://someotherprojectref.supabase.co';

describe('supabaseRef', () => {
  it('reads the project ref from the Supabase URL host', () => {
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: DEV_URL })).toBe(DEV_SUPABASE_REF);
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: `${OTHER_URL}/rest/v1?x=1` })).toBe('someotherprojectref');
  });

  it('returns null for a missing, empty or unparseable URL', () => {
    expect(supabaseRef({})).toBeNull();
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: '' })).toBeNull();
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: 'not a url' })).toBeNull();
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: DEV_SUPABASE_REF })).toBeNull();
  });

  it('takes the first host label, whatever the domain', () => {
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321' })).toBe('localhost');
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: `https://${DEV_SUPABASE_REF}.example.test` })).toBe(DEV_SUPABASE_REF);
  });
});

describe('isDevSurface', () => {
  it('is false in production even with the dev ref and the dev branch', () => {
    expect(isDevSurface({
      VERCEL: '1', VERCEL_ENV: 'production', NEXT_PUBLIC_SUPABASE_URL: DEV_URL, VERCEL_GIT_COMMIT_REF: DEV_BRANCH,
    })).toBe(false);
  });

  it('is false off Vercel (local next dev), even with the dev ref', () => {
    expect(isDevSurface({ NEXT_PUBLIC_SUPABASE_URL: DEV_URL, VERCEL_GIT_COMMIT_REF: DEV_BRANCH })).toBe(false);
    expect(isDevSurface({ VERCEL: '', NEXT_PUBLIC_SUPABASE_URL: DEV_URL })).toBe(false);
  });

  it('is true on a Vercel preview pointed at the dev Supabase project', () => {
    expect(isDevSurface({ VERCEL: '1', VERCEL_ENV: 'preview', NEXT_PUBLIC_SUPABASE_URL: DEV_URL })).toBe(true);
  });

  it('is true on every dev branch even before its Supabase env is set', () => {
    for (const branch of DEV_BRANCHES) {
      expect(isDevSurface({ VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: branch })).toBe(true);
    }
    expect(DEV_BRANCHES).toContain(DEV_BRANCH);
  });

  it('is false on a preview of another branch against another project', () => {
    expect(isDevSurface({
      VERCEL: '1', VERCEL_ENV: 'preview', NEXT_PUBLIC_SUPABASE_URL: OTHER_URL, VERCEL_GIT_COMMIT_REF: 'feature/x',
    })).toBe(false);
    expect(isDevSurface({ VERCEL: '1', VERCEL_ENV: 'preview' })).toBe(false);
  });

  it('does not match a branch by prefix or case', () => {
    expect(isDevSurface({ VERCEL: '1', VERCEL_GIT_COMMIT_REF: `${DEV_BRANCH}-2` })).toBe(false);
    expect(isDevSurface({ VERCEL: '1', VERCEL_GIT_COMMIT_REF: DEV_BRANCH.toUpperCase() })).toBe(false);
  });

  it('ignores the allowlist flag: it never decides the surface', () => {
    expect(isDevSurface({ VERCEL: '1', [DEV_API_ALLOWLIST_FLAG]: '1' })).toBe(false);
    expect(isDevSurface({ VERCEL: '1', NEXT_PUBLIC_SUPABASE_URL: DEV_URL, [DEV_API_ALLOWLIST_FLAG]: '0' })).toBe(true);
  });
});

describe('pathMatches', () => {
  it('matches literal paths exactly', () => {
    expect(pathMatches('/api/feed', '/api/feed')).toBe(true);
    expect(pathMatches('/api/feed', '/api/feeds')).toBe(false);
    expect(pathMatches('/api/feed', '/api/Feed')).toBe(false);
  });

  it('`*` matches exactly one non-empty segment', () => {
    expect(pathMatches('/api/events/*', '/api/events/abc-123')).toBe(true);
    expect(pathMatches('/api/events/*', '/api/events/')).toBe(false);
    expect(pathMatches('/api/events/*', '/api/events')).toBe(false);
    expect(pathMatches('/api/events/*', '/api/events/a/b')).toBe(false);
  });

  it('handles several wildcards independently', () => {
    const p = '/api/athletes/*/records/run/*';
    expect(pathMatches(p, '/api/athletes/a1/records/run/r9')).toBe(true);
    expect(pathMatches(p, '/api/athletes//records/run/r9')).toBe(false);
    expect(pathMatches(p, '/api/athletes/a1/records/ride/r9')).toBe(false);
  });

  it('rejects prefixes and trailing-slash variants', () => {
    expect(pathMatches('/api/feed', '/api/feed/')).toBe(false);
    expect(pathMatches('/api/feed', '/api/feed/comments')).toBe(false);
    expect(pathMatches('/api/feed/comments', '/api/feed')).toBe(false);
  });

  it('treats `*` as literal-only in the pattern, not in the path', () => {
    expect(pathMatches('/api/feed', '/api/*')).toBe(false);
    expect(pathMatches('/api/*', '/api/*')).toBe(true);
  });
});

describe('isDevApiRequestAllowed', () => {
  const on = { [DEV_API_ALLOWLIST_FLAG]: '1' };

  it('allows a listed method + path when the flag is exactly "1"', () => {
    expect(isDevApiRequestAllowed('GET', '/api/feed', on)).toBe(true);
    expect(isDevApiRequestAllowed('POST', '/api/activities/act-1/kudos', on)).toBe(true);
  });

  it('refuses everything when the flag is unset or not exactly "1"', () => {
    for (const v of [undefined, '', '0', 'true', '1 ', 'yes']) {
      expect(isDevApiRequestAllowed('GET', '/api/feed', { [DEV_API_ALLOWLIST_FLAG]: v })).toBe(false);
    }
    expect(isDevApiRequestAllowed('GET', '/api/feed', {})).toBe(false);
  });

  it('refuses a listed path under an unlisted method', () => {
    expect(isDevApiRequestAllowed('DELETE', '/api/feed', on)).toBe(false);
    expect(isDevApiRequestAllowed('PUT', '/api/activities/act-1/kudos', on)).toBe(false);
  });

  it('is case-sensitive on the method (fails closed)', () => {
    expect(isDevApiRequestAllowed('get', '/api/feed', on)).toBe(false);
  });

  it('refuses unlisted paths, including the deliberately absent ones', () => {
    expect(isDevApiRequestAllowed('POST', '/api/admin/login', on)).toBe(false);
    expect(isDevApiRequestAllowed('POST', '/api/admin/move', on)).toBe(false);
    expect(isDevApiRequestAllowed('POST', '/api/public/signup', on)).toBe(false);
    expect(isDevApiRequestAllowed('GET', '/api/nope', on)).toBe(false);
  });

  it('refuses a trailing slash or extra segment on a listed path', () => {
    expect(isDevApiRequestAllowed('GET', '/api/feed/', on)).toBe(false);
    expect(isDevApiRequestAllowed('GET', '/api/feed/extra/deep', on)).toBe(false);
  });
});

describe('DEV_API_ALLOWLIST shape', () => {
  it('has only known methods, /api/ paths, no trailing slash and no duplicates', () => {
    const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
    const seen = new Set<string>();
    for (const [m, p] of DEV_API_ALLOWLIST) {
      expect(methods.has(m), `${m} ${p}`).toBe(true);
      expect(p.startsWith('/api/'), p).toBe(true);
      expect(p.endsWith('/'), p).toBe(false);
      expect(p.includes('?'), p).toBe(false);
      for (const seg of p.split('/').slice(1)) {
        expect(seg === '*' || (seg.length > 0 && !seg.includes('*')), p).toBe(true);
      }
      const key = `${m} ${p}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });

  it('every entry admits a synthetic concrete request for itself', () => {
    const env = { [DEV_API_ALLOWLIST_FLAG]: '1' };
    for (const [m, p] of DEV_API_ALLOWLIST) {
      const concrete = p.replace(/\*/g, 'x1');
      expect(isDevApiRequestAllowed(m, concrete, env), `${m} ${concrete}`).toBe(true);
    }
  });
});
