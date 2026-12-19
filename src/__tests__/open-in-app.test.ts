import { describe, expect, it } from 'vitest';
import { openDecision, openInAppHref, safeTarget } from '@/lib/open-in-app';

const SITE = 'https://club.example';

/** Where a browser standing on /open would actually go. */
const landsOn = (to: string) => new URL(safeTarget(to), `${SITE}/open`).origin;

describe('safeTarget', () => {
  it.each([
    '/',
    '/dashboard/entry-queue?at=mine',
    '/feed?x=1&y=2#top',
    '/feed?next=https://other.example/a//b',
    '/dashboard/ריצה ארוכה',
  ])('keeps the on-site path %j unchanged', (path) => {
    expect(safeTarget(path)).toBe(path);
    expect(landsOn(path)).toBe(SITE);
  });

  it.each([null, undefined, '', 'dashboard', ' /feed', '?to=/feed', '#top'])(
    'falls back to the dashboard for %j, which is not an absolute path',
    (input) => {
      expect(safeTarget(input)).toBe('/dashboard');
    },
  );

  it.each([
    'https://evil.example',
    'javascript:alert(1)',
    '//evil.example',
    '///evil.example',
    '/\\evil.example',
    '\\\\evil.example',
  ])('refuses %j, which leaves the site', (input) => {
    expect(safeTarget(input)).toBe('/dashboard');
  });

  // The URL parser drops tab, CR and LF, so "/<tab>/host" is read as "//host".
  it.each(['/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/\t\\evil.example', '/\r\n\t//evil.example'])(
    'refuses %j, which a browser reads as another origin',
    (input) => {
      expect(new URL(input, SITE).origin).not.toBe(SITE);
      expect(safeTarget(input)).toBe('/dashboard');
      expect(landsOn(input)).toBe(SITE);
    },
  );

  it('refuses the same trick arriving percent-encoded in the query string', () => {
    const to = new URL(`${SITE}/open?to=/%09/evil.example`).searchParams.get('to');
    expect(safeTarget(to)).toBe('/dashboard');
  });
});

describe('openInAppHref', () => {
  it('points at /open with the path encoded into one parameter', () => {
    expect(openInAppHref(SITE, '/dashboard/entry-queue?at=mine')).toBe(
      `${SITE}/open?to=%2Fdashboard%2Fentry-queue%3Fat%3Dmine`,
    );
  });

  it.each(['/a?b=1&c=2', '/feed?x=1#top', '/search?q=a+b%20c', '/dashboard/ריצה'])(
    'round-trips %j through the link and safeTarget',
    (path) => {
      const url = new URL(openInAppHref(SITE, path));
      expect(url.pathname).toBe('/open');
      expect(url.hash).toBe('');
      expect([...url.searchParams.keys()]).toEqual(['to']);
      expect(safeTarget(url.searchParams.get('to'))).toBe(path);
    },
  );
});

describe('openDecision', () => {
  it.each([
    { standalone: false, iosSafari: true, expected: 'handoff' },
    { standalone: true, iosSafari: true, expected: 'forward' },
    { standalone: false, iosSafari: false, expected: 'forward' },
    { standalone: true, iosSafari: false, expected: 'forward' },
  ])('standalone=$standalone iosSafari=$iosSafari -> $expected', ({ expected, ...env }) => {
    expect(openDecision(env)).toBe(expected);
  });
});
