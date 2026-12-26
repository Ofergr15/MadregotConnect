import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAuthorizedCron } from '@/lib/cron/auth';

/**
 * Every scheduled job checks its caller through lib/cron/auth.ts (cronAuthDenied for the
 * legacy crons, isAuthorizedCron where a route is closed in every environment) and reports
 * to Sentry Crons through monitorCron (lib/sentry/cron.ts).
 */
const req = (auth?: string) => new Request('http://x/api/cron/tick', { headers: auth ? { authorization: auth } : {} });

describe('isAuthorizedCron', () => {
  it('accepts exactly Bearer <secret>', () => {
    expect(isAuthorizedCron(req('Bearer s3cret'), { CRON_SECRET: 's3cret' })).toBe(true);
  });

  it('refuses a wrong, missing or differently shaped header', () => {
    const env = { CRON_SECRET: 's3cret' };
    expect(isAuthorizedCron(req('Bearer nope'), env)).toBe(false);
    expect(isAuthorizedCron(req(), env)).toBe(false);
    expect(isAuthorizedCron(req('s3cret'), env)).toBe(false);
    expect(isAuthorizedCron(req('bearer s3cret'), env)).toBe(false);
  });

  it('refuses everyone when CRON_SECRET is unset or empty', () => {
    expect(isAuthorizedCron(req('Bearer '), {})).toBe(false);
    expect(isAuthorizedCron(req('Bearer undefined'), {})).toBe(false);
    expect(isAuthorizedCron(req('Bearer '), { CRON_SECRET: '' })).toBe(false);
  });
});

describe('every /api/cron route goes through the shared guard', () => {
  const dir = join(process.cwd(), 'src/app/api/cron');
  const routes = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, src: readFileSync(join(dir, d.name, 'route.ts'), 'utf8') }));

  it('finds the cron routes', () => {
    expect(routes.length).toBeGreaterThanOrEqual(15);
  });

  for (const { name, src } of routes) {
    it(`${name}: checks the caller through lib/cron/auth.ts, never by hand`, () => {
      expect(src.includes('isAuthorizedCron(request)') || src.includes('cronAuthDenied(request)')).toBe(true);
      expect(src).not.toMatch(/Bearer \$\{/);
      expect(src).not.toMatch(/process\.env\.CRON_SECRET/);
    });

    it(`${name}: every exported method is wrapped in monitorCron`, () => {
      const methods = [...src.matchAll(/^export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b(.*)$/gm)];
      expect(methods.length).toBeGreaterThan(0);
      for (const [, method, rest] of methods) {
        const wrapped = /monitorCron\(/.test(rest) || new RegExp(`^const (\\w+) = monitorCron\\([\\s\\S]*?^export const ${method} = \\1;`, 'm').test(src);
        expect(wrapped, `${name} ${method}`).toBe(true);
      }
    });
  }
});
