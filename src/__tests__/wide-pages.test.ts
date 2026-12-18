import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isWidePath, NARROW_PREFIXES, WIDE_PREFIXES } from '@/lib/wide-pages';

// The basic table (each prefix on its own, null/empty, sibling names) is in
// src/lib/__tests__/wide-pages.test.ts. This file covers what it leaves open.

const ALL_PREFIXES = [...WIDE_PREFIXES, ...NARROW_PREFIXES];
const APP_DIR = path.resolve(__dirname, '../app/(app)');

describe('isWidePath: nested screens', () => {
  it.each(WIDE_PREFIXES)('%s/<child> is wide at any depth', (p) => {
    expect(isWidePath(`${p}/abc`)).toBe(true);
    expect(isWidePath(`${p}/abc/def`)).toBe(true);
  });

  it.each(NARROW_PREFIXES)('%s/<child> stays narrow', (p) => {
    expect(isWidePath(`${p}/abc`)).toBe(false);
  });

  it('decides on the start of the path, not on a wide route further in', () => {
    expect(isWidePath('/feed/dashboard/people')).toBe(false);
    expect(isWidePath('/x/dashboard/people')).toBe(false);
  });
});

describe('isWidePath: query, hash and trailing slashes', () => {
  it.each([
    '/dashboard/people?tab=1',
    '/dashboard/people#top',
    '/dashboard/people?tab=1#top',
    '/dashboard/people#top?tab=1',
    '/dashboard/people///',
    '/dashboard/people/7/?from=/feed',
  ])('%s is wide', (p) => {
    expect(isWidePath(p)).toBe(true);
  });

  it('never reads a route out of the query or hash', () => {
    expect(isWidePath('/dashboard/profile?next=/dashboard/people')).toBe(false);
    expect(isWidePath('/dashboard#/dashboard/people')).toBe(false);
  });

  it.each(['?tab=1', '#top', '/', '///', '/?tab=1'])('%s has no screen, so it is narrow', (p) => {
    expect(isWidePath(p)).toBe(false);
  });
});

describe('isWidePath: look-alike routes', () => {
  it('tells the wide feedback screen from the narrow feed', () => {
    expect(isWidePath('/dashboard/feedback')).toBe(true);
    expect(isWidePath('/dashboard/feed')).toBe(false);
  });

  it('needs the whole absolute path, in the same case', () => {
    expect(isWidePath('dashboard/people')).toBe(false);
    expect(isWidePath('/people')).toBe(false);
    expect(isWidePath('/Dashboard/People')).toBe(false);
  });
});

describe('the prefix lists', () => {
  it.each(ALL_PREFIXES)('%s is absolute, with no trailing slash, query or hash', (p) => {
    expect(p).toMatch(/^(\/[a-z0-9-]+)+$/);
  });

  it('has no duplicate and no prefix nested under another', () => {
    // Narrow is checked first, so an overlap would silently switch a wide screen off.
    const clashes = ALL_PREFIXES.flatMap((a, i) =>
      ALL_PREFIXES.filter((b, j) => i !== j && (a === b || b.startsWith(`${a}/`))).map((b) => `${a} > ${b}`),
    );
    expect(clashes).toEqual([]);
  });

  it.each(ALL_PREFIXES)('%s is a real screen in the signed-in shell', (p) => {
    expect(existsSync(path.join(APP_DIR, p, 'page.tsx'))).toBe(true);
  });
});
