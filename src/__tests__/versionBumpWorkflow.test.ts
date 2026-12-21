import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Q-166: /api/version sat at 2.41.505 through seven deploys because nothing in the release
 * path ran `version:bump`. version-bump.yml runs it with --if-live on every push to main,
 * so main is one version ahead of production once per release.
 */
const wf = readFileSync(join(__dirname, '../../.github/workflows/version-bump.yml'), 'utf8');
const release = readFileSync(join(__dirname, '../../.github/workflows/daily-release.yml'), 'utf8');

describe('.github/workflows/version-bump.yml', () => {
  it('runs on push to main (and by hand), never on a schedule', () => {
    expect(wf).toMatch(/on:\n {2}push:\n {4}branches: \[main\]/);
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).not.toMatch(/schedule:/);
  });

  it('bumps only when the version is live, and a skip commits nothing', () => {
    expect(wf).toContain('node scripts/bump-version.mjs --if-live');
    expect(wf).toContain('case "$OUT" in skip:*) exit 0 ;; esac');
    expect(wf.indexOf('skip:*) exit 0')).toBeLessThan(wf.indexOf('git commit'));
  });

  it('pushes to main only, never to production, and runs one at a time', () => {
    expect(wf).toContain('git push origin HEAD:main');
    expect(wf).not.toMatch(/refs\/heads\/production|--force/);
    expect(wf).toMatch(/concurrency:\n {2}group: version-bump\n {2}cancel-in-progress: false/);
    expect(wf).toContain('fetch-depth: 0');
  });
});

describe('daily-release.yml version warning (Q-166)', () => {
  it('warns, never fails, when the approved commit carries the live version', () => {
    const warn = release.indexOf('/api/version will not move');
    expect(warn).toBeGreaterThan(-1);
    expect(release).toMatch(/::warning::Approved commit \$SHA carries the live version/);
    expect(warn).toBeLessThan(release.indexOf('git push origin "$SHA:refs/heads/production"'));
    const block = release.slice(release.indexOf('# Q-166: warn only'), release.indexOf('git push origin "$SHA:refs/heads/production"'));
    expect(block).not.toContain('exit 1');
  });
});
