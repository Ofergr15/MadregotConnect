import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getSortedRoutes } from 'next/dist/shared/lib/router/utils';
import { getRouteRegex } from 'next/dist/shared/lib/router/utils/route-regex';
import { getRouteMatcher } from 'next/dist/shared/lib/router/utils/route-matcher';
import vercel from '../../vercel.json';
import { NATIVE_API_PATHS } from './fixtures/native-api-paths';

/**
 * An unknown /api path answers a small JSON 404, and the route that does it takes nothing from any
 * other: the real tree under src/app is resolved with Next's own sorting and matching, once with it
 * and once without.
 */
const APP = join(__dirname, '..', 'app');
const CATCH_ALL = '/api/[[...unknown]]';

/** Every URL pattern the app serves: route handlers and pages, route groups removed. */
function patterns(dir: string, at = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name.startsWith('_') ? [] : patterns(join(dir, e.name), /^\(.*\)$/.test(e.name) ? at : `${at}/${e.name}`);
    return /^(route|page)\.(ts|tsx|js|jsx)$/.test(e.name) ? [at || '/'] : [];
  });
}
const ALL = [...new Set(patterns(APP))];
const isDynamic = (p: string) => p.includes('[');

/** Next's resolution: an exact path first, then the dynamic patterns in specificity order. */
function resolver(all: string[]) {
  const fixed = new Set(all.filter((p) => !isDynamic(p)));
  // Throws when two patterns are ambiguous, as the build does.
  const dynamic = getSortedRoutes(all.filter(isDynamic)).map((p) => ({ p, match: getRouteMatcher(getRouteRegex(p)) }));
  return (path: string) => (fixed.has(path) ? path : dynamic.find((d) => d.match(path))?.p ?? null);
}
const now = resolver(ALL);
const before = resolver(ALL.filter((p) => p !== CATCH_ALL));

/** Paths a pattern serves: an optional or a catch-all segment with none, one and two values. */
function samples(p: string): string[] {
  return p.split('/').slice(1).reduce<string[]>((acc, seg) => {
    const values = seg.startsWith('[[...') ? ['', '/a', '/a/b'] : seg.startsWith('[...') ? ['/a', '/a/b'] : seg.startsWith('[') ? ['/x-1', '/2026-12-27', '/00000000-0000-4000-8000-000000000001'] : [`/${seg}`];
    return acc.flatMap((a) => values.map((v) => a + v));
  }, ['']);
}

const real = ALL.filter((p) => p !== CATCH_ALL);
const api = real.filter((p) => p.startsWith('/api/'));

describe('the unknown /api route takes nothing from the others', () => {
  it('the tree was really walked', () => {
    expect(ALL).toContain(CATCH_ALL);
    expect(api.length).toBeGreaterThan(600);
    expect(api.filter(isDynamic).length).toBeGreaterThan(50);
  });

  it('every path every route and page serves goes where it went before', () => {
    const moved = real.flatMap(samples).filter((path) => now(path) !== before(path) || now(path) === CATCH_ALL || now(path) === null);
    expect(moved).toEqual([]);
  });

  it('sign-in, webhooks, callbacks and every scheduled job', () => {
    const must = [
      '/auth/callback', '/api/auth/email-code', '/api/auth/apple', '/api/native/auth/refresh', '/api/auth/resolve-role',
      '/api/strava/webhook', '/api/strava/callback', '/api/webhooks/resend', '/api/sentry/alert-hook',
      '/api/garmin/sso-callback', '/api/garmin/sso-callback/app',
      ...vercel.crons.map((c) => c.path),
    ];
    expect(must.filter((p) => now(p) !== p)).toEqual([]);
  });

  it('nothing but /api: a page or a file outside it never lands here', () => {
    for (const p of ['/', '/feed', '/nope', '/apis', '/apiary/x', '/auth/nope', '/_next/static/x.js']) expect(now(p)).not.toBe(CATCH_ALL);
  });

  it('what the phone app asks for and has a route still has it', () => {
    const paths = NATIVE_API_PATHS.map((p) => `/${String(p).replace(/^\//, '').split('?')[0]}`.replace(/\*|\[[^\]]+\]|\{[^}]+\}/g, 'x-1'));
    expect(paths.length).toBeGreaterThan(100);
    expect(paths.filter((p) => now(p) !== (before(p) ?? CATCH_ALL))).toEqual([]);
  });
});

describe('what it answers', () => {
  const unknown = [
    '/api', '/api/nope', '/api/nope/deeper/still', '/api/feed/nope/nope', '/api/version/nope', '/api/cron/nope',
    '/api/admin/members/x-1/lifecycle/nope', '/api/plan-builder/weeks/2026-12-27/nope', '/api/auth/nope', '/api/%D7%90',
  ];
  it('the paths nobody serves, at every depth and beside real ones', () => {
    expect(unknown.map((p) => [p, before(p), now(p)])).toEqual(unknown.map((p) => [p, null, CATCH_ALL]));
  });

  it.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const)('%s: 404, a few bytes of JSON, with a session or without', async (method) => {
    const route = await import('@/app/api/[[...unknown]]/route') as unknown as Record<string, (r: Request) => Promise<Response> | Response>;
    for (const headers of [{}, { authorization: 'Bearer x' }] as Record<string, string>[]) {
      const res = await route[method](new Request('http://x/api/nope', { method, headers }));
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).toBe('{"error":"not_found"}');
    }
  });
});
