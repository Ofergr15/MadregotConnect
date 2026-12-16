import { describe, expect, it } from 'vitest';
import { openDecision, openInAppHref, safeTarget } from '@/lib/open-in-app';
import { isWidePath } from '@/lib/wide-pages';

describe('safeTarget (the /open door must never leave this site)', () => {
  it('keeps in-app paths, with query and hash', () => {
    expect(safeTarget('/dashboard/people')).toBe('/dashboard/people');
    expect(safeTarget('/feed?x=1#top')).toBe('/feed?x=1#top');
  });

  it.each([
    ['empty', ''],
    ['null', null],
    ['undefined', undefined],
    ['absolute url', 'https://evil.example/x'],
    ['protocol-relative', '//evil.example/x'],
    ['backslash trick', '/\\evil.example'],
    ['relative path', 'dashboard'],
    ['javascript scheme', 'javascript:alert(1)'],
  ])('falls back to /dashboard for %s', (_name, input) => {
    expect(safeTarget(input as string | null | undefined)).toBe('/dashboard');
  });
});

describe('openInAppHref', () => {
  it('encodes the path so its query cannot escape the to= parameter', () => {
    const href = openInAppHref('https://app.example', '/a?b=1&c=2');
    expect(href).toBe('https://app.example/open?to=%2Fa%3Fb%3D1%26c%3D2');
    expect(new URL(href).searchParams.get('to')).toBe('/a?b=1&c=2');
  });
});

describe('openDecision', () => {
  it('only stops on iOS Safari outside the installed app', () => {
    expect(openDecision({ standalone: false, iosSafari: true })).toBe('handoff');
    expect(openDecision({ standalone: true, iosSafari: true })).toBe('forward');
    expect(openDecision({ standalone: false, iosSafari: false })).toBe('forward');
    expect(openDecision({ standalone: true, iosSafari: false })).toBe('forward');
  });
});

describe('isWidePath', () => {
  it('is wide for listed admin screens and their children', () => {
    expect(isWidePath('/dashboard/athletes')).toBe(true);
    expect(isWidePath('/dashboard/athletes/123')).toBe(true);
  });

  it('ignores query, hash and trailing slashes', () => {
    expect(isWidePath('/dashboard/people/?tab=1')).toBe(true);
    expect(isWidePath('/dashboard/roles#x')).toBe(true);
  });

  it('does not match a sibling that merely shares a prefix', () => {
    expect(isWidePath('/dashboard/athletes-extra')).toBe(false);
  });

  it('keeps runner screens narrow and unknown or empty paths false', () => {
    expect(isWidePath('/dashboard/profile')).toBe(false);
    expect(isWidePath('/feed')).toBe(false);
    expect(isWidePath('/dashboard/unknown')).toBe(false);
    expect(isWidePath(null)).toBe(false);
    expect(isWidePath(undefined)).toBe(false);
    expect(isWidePath('')).toBe(false);
  });
});
