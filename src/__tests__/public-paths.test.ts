import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_PATHS, isPublicPath } from '@/lib/public-paths';

/**
 * The exported list and matcher of lib/public-paths.ts. MaintenanceGate covers, and
 * UpdatePrompt may reload, every page this answers false for, so both directions matter:
 * a stranger's page must match, and an app page must not match by a shared prefix.
 */
describe('PUBLIC_PATHS', () => {
  it('holds absolute paths with no trailing slash, each once', () => {
    for (const p of PUBLIC_PATHS) expect(p).toMatch(/^\/$|^(\/[a-z0-9-]+)+$/);
    expect(new Set(PUBLIC_PATHS).size).toBe(PUBLIC_PATHS.length);
  });

  it.each(PUBLIC_PATHS)('%s has a folder in src/app', (p) => {
    expect(existsSync(join(process.cwd(), 'src/app', p))).toBe(true);
  });
});

describe('isPublicPath', () => {
  it.each(PUBLIC_PATHS)('%s is public', (p) => {
    expect(isPublicPath(p)).toBe(true);
  });

  it.each([
    '/join/synthetic-token',
    '/join/academy/synthetic-token',
    '/claim/synthetic-token',
    '/auth/callback',
    '/login/',
  ])('%s is public, as a page under a public one', (p) => {
    expect(isPublicPath(p)).toBe(true);
  });

  it.each(['/dashboard', '/dashboard/settings', '/feed', '/admin', '/patrick'])(
    '%s is not public: "/" does not match every path',
    (p) => {
      expect(isPublicPath(p)).toBe(false);
    },
  );

  it.each(['/joined', '/login-help', '/academy-reports', '/authors', '/u211'])(
    '%s is not public: it only starts with the same letters',
    (p) => {
      expect(isPublicPath(p)).toBe(false);
    },
  );

  it.each(['/dashboard/academy', '/feed/login', '/admin/join/abc'])(
    '%s is not public: the public name is deeper in the path',
    (p) => {
      expect(isPublicPath(p)).toBe(false);
    },
  );

  it.each(['', 'login', '/Login', ' /login'])('%j is not public: the match is exact', (p) => {
    expect(isPublicPath(p)).toBe(false);
  });
});
