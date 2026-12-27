import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cronAuthDenied } from '@/lib/cron/auth';

/**
 * ROLE-AUDIT S14: the legacy crons checked the bearer only `if (cronSecret)`, so a production
 * deploy with CRON_SECRET unset let anyone fire mails, pushes and syncs. lib/cron/auth.ts fails
 * closed in production; every legacy cron route goes through it.
 */

const req = (auth?: string) => new Request('http://x/api/cron/tick', { headers: auth ? { authorization: auth } : {} });

describe('cronAuthDenied', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('production with no CRON_SECRET: every call is 401, even one with a bearer', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CRON_SECRET', '');
    for (const r of [req(), req('Bearer '), req('Bearer undefined')]) {
      const res = cronAuthDenied(r);
      expect(res?.status).toBe(401);
      expect(await res!.json()).toEqual({ error: 'Unauthorized', code: 'unauthenticated' });
    }
  });

  it('a set secret is enforced in every environment', () => {
    for (const env of ['production', 'development', 'test']) {
      vi.stubEnv('NODE_ENV', env);
      vi.stubEnv('CRON_SECRET', 's3cret');
      expect(cronAuthDenied(req())?.status).toBe(401);
      expect(cronAuthDenied(req('Bearer nope'))?.status).toBe(401);
      expect(cronAuthDenied(req('s3cret'))?.status).toBe(401);
      expect(cronAuthDenied(req('Bearer s3cret'))).toBeNull();
    }
  });

  it('outside production an unset secret stays open (local dev, tests)', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('CRON_SECRET', '');
    expect(cronAuthDenied(req())).toBeNull();
  });
});

describe('every legacy cron route uses the fail-closed check', () => {
  const routes = ['detect', 'wellness', 'academy-report', 'partner-orders', 'photos-mirror', 'badges', 'notifications', 'workout-watch', 'tick', 'sync'];
  it.each(routes)('cron/%s', (name) => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/cron', name, 'route.ts'), 'utf8');
    expect(src).toContain('cronAuthDenied(request)');
    // The old fail-open shape must not come back.
    expect(src).not.toMatch(/if \(cronSecret\)|cronSecret &&/);
  });
});
