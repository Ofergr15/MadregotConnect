import { describe, expect, it } from 'vitest';
import {
  compareVersions, decideBump, nextVersion, versionsInSubjects, withAppVersion,
} from '../../scripts/version-bump-logic.mjs';

// Q-166: /api/version sat at 2.41.505 across releases because nothing in the release
// path ran `npm run version:bump` — the train ships the approved main SHA verbatim.
// `--if-live` lets automation run the bump after every push to main and have it fire
// exactly once per release.

describe('decideBump --if-live', () => {
  it('bumps when main carries the version that is already live (the 2.41.505 case)', () => {
    expect(decideBump({ ifLive: true, localVersion: '2.41.505', liveVersion: '2.41.505' }).bump).toBe(true);
  });

  it('skips when main is already ahead of production (bumped once since the last release)', () => {
    const d = decideBump({ ifLive: true, localVersion: '2.41.506', liveVersion: '2.41.505' });
    expect(d.bump).toBe(false);
    expect(d.error).toBeUndefined();
    expect(d.reason).toContain('not live yet');
  });

  it('bumps when main is somehow behind production', () => {
    expect(decideBump({ ifLive: true, localVersion: '2.41.504', liveVersion: '2.41.505' }).bump).toBe(true);
  });

  it('compares numerically, not as strings', () => {
    expect(decideBump({ ifLive: true, localVersion: '2.41.1000', liveVersion: '2.41.999' }).bump).toBe(false);
  });

  it('refuses loudly, never skips silently, when production cannot be read', () => {
    for (const liveVersion of [null, undefined, '', 'garbage']) {
      const d = decideBump({ ifLive: true, localVersion: '2.41.505', liveVersion });
      expect(d.bump).toBe(false);
      expect(d.error).toMatch(/production version unknown/);
    }
  });

  it('without --if-live always bumps (the manual `npm run version:bump`)', () => {
    expect(decideBump({ ifLive: false, localVersion: '2.41.506', liveVersion: '2.41.505' }).bump).toBe(true);
    expect(decideBump({ ifLive: false, localVersion: '2.41.505', liveVersion: null }).bump).toBe(true);
  });
});

describe('nextVersion', () => {
  it('is one patch above the highest real version seen, across all sources', () => {
    expect(nextVersion(['2.41.505', null, '2.41.505', '2.41.232', '', 'x'])).toBe('2.41.506');
    expect(nextVersion(['2.41.9', '2.41.10'])).toBe('2.41.11');
  });

  it('never reuses a live version even when main reads lower', () => {
    expect(nextVersion(['2.41.504', '2.41.505'])).toBe('2.41.506');
  });

  it('is null when nothing real was seen', () => {
    expect(nextVersion([null, '', 'v2'])).toBeNull();
  });
});

describe('helpers', () => {
  it('versionsInSubjects pulls every x.y.z from commit subjects', () => {
    expect(versionsInSubjects('chore(release): 2.41.505 (#531)\nfix: thing (2.41.503)\nno version')).toEqual(['2.41.505', '2.41.503']);
    expect(versionsInSubjects(undefined)).toEqual([]);
  });

  it('compareVersions orders by major, minor, patch', () => {
    expect(compareVersions('2.41.505', '2.41.505')).toBe(0);
    expect(compareVersions('2.42.0', '2.41.999')).toBeGreaterThan(0);
    expect(compareVersions('2.41.5', '2.41.50')).toBeLessThan(0);
  });

  it('withAppVersion rewrites only the APP_VERSION line, null when it is missing', () => {
    const src = "// header\nexport const APP_VERSION = '2.41.505';\n";
    expect(withAppVersion(src, '2.41.506')).toBe("// header\nexport const APP_VERSION = '2.41.506';\n");
    expect(withAppVersion('export const OTHER = 1;\n', '2.41.506')).toBeNull();
  });
});
