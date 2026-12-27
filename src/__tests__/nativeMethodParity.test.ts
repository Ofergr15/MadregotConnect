import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { NATIVE_API_CALLS } from './fixtures/native-api-calls';

/**
 * Next answers 405 when a route file exists but does not export the request's method. The native app got
 * 405s on 15.12; three routes lacked a method the app sends (GET day-session/late, GET academy/self-report,
 * PUT plans/nutrition). This pins every (method, path) the native app calls (fixtures/native-api-calls.ts)
 * against the route exports on this tree, so the next missing export fails here, not on a phone.
 *
 * NO_ROUTE: native paths with no route file at all (a 404, not a 405) — native ahead of the server, or a
 * server feature that was dropped. Kept exact both ways, so a route that lands (or a call that goes) is noticed.
 */
const NO_ROUTE: readonly string[] = [
  'DELETE api/admin/access-groups/:param',
  'DELETE api/admin/access-groups/:param/members',
  'DELETE api/admin/surveys/recurring',
  'DELETE api/pro/white-papers/:param',
  'GET api/admin/access-groups',
  'GET api/admin/access-groups/:param',
  'GET api/admin/ai-summaries',
  'GET api/admin/surveys/recurring',
  'GET api/admin/users/:param/screens',
  'GET api/ai-summaries/:param',
  'GET api/ai-summaries/latest',
  'GET api/pro/white-papers',
  'PATCH api/admin/access-groups/:param',
  'PATCH api/admin/surveys/recurring',
  'POST api/admin/access-groups',
  'POST api/admin/access-groups/:param/members',
  'POST api/admin/ai-summaries/:param/publish',
  'POST api/admin/ai-summaries/generate',
  'POST api/admin/data-check/reconnect',
  'POST api/admin/surveys/recurring',
  'POST api/auth/email-link/redeem',
  'POST api/client-metrics',
  'POST api/pro/white-papers',
  'PUT api/admin/access-groups/:param/screens',
  'PUT api/admin/ai-summaries/:param',
];

const ROOT = join(__dirname, '..', '..');
const API = join(ROOT, 'src', 'app', 'api');
const METHOD = '(GET|POST|PUT|PATCH|DELETE)';

/** Next's own matching, enough for this tree (no route groups; the 404 catch-all is no route): a literal dir wins, else `[x]`. */
function resolveRoute(path: string): string | null {
  let dir = API;
  for (const seg of path.replace(/^api\//, '').split('/')) {
    const kids = readdirSync(dir).filter((k) => statSync(join(dir, k)).isDirectory());
    const next = (!seg.includes(':param') && kids.includes(seg) ? seg : null) ?? kids.find((k) => /^\[[^.[]/.test(k));
    if (!next) return null;
    dir = join(dir, next);
  }
  const file = join(dir, 'route.ts');
  return existsSync(file) ? file : null;
}

/** The HTTP handlers a route file exports: `export (async) function GET`, `export const GET`, `export { GET }`. */
function exportsOf(file: string): Set<string> {
  const src = readFileSync(file, 'utf8');
  const out = new Set<string>();
  for (const m of src.matchAll(new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${METHOD}\\b`, 'g'))) out.add(m[1]);
  for (const block of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const m of block[1].matchAll(new RegExp(`\\b${METHOD}\\b`, 'g'))) out.add(m[1]);
  }
  return out;
}

const resolved = NATIVE_API_CALLS.map(([method, path, at]) => {
  const file = resolveRoute(path);
  return { key: `${method} ${path}`, method, path, at, file, exported: file ? exportsOf(file) : null };
});

describe('native (method, path) ↔ route exports', () => {
  it('the fixture is sorted and has no duplicates', () => {
    const keys = NATIVE_API_CALLS.map(([m, p]) => `${p} ${m}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(keys);
  });

  it('every native call whose route exists hits an exported method (no 405)', () => {
    const gaps = resolved
      .filter((r) => r.file && !r.exported!.has(r.method))
      .map((r) => `${r.key} (native ${r.at}) -> ${relative(ROOT, r.file!)} exports ${[...r.exported!].sort().join(', ') || 'nothing'}`);
    expect(gaps).toEqual([]);
  });

  it('the paths with no route are exactly NO_ROUTE (404s, not 405s)', () => {
    expect(resolved.filter((r) => !r.file).map((r) => r.key).sort()).toEqual([...NO_ROUTE].sort());
  });

  it('pins the three handlers this suite was written for', () => {
    for (const key of ['GET api/day-session/late', 'GET api/academy/self-report', 'PUT api/plans/nutrition']) {
      const r = resolved.find((x) => x.key === key);
      expect(r, key).toBeDefined();
      expect(r!.exported!.has(r!.method), key).toBe(true);
    }
  });
});
