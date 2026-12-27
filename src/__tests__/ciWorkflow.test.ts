import { describe, expect, it } from 'vitest';
import fs from 'fs';

/**
 * Task 228: CI runs `npm run check`'s steps as parallel jobs. The split must not drop one:
 * every step of the local `check` script has a CI job, and the `check` job that the branch
 * rules require waits for all of them and fails unless each one succeeded.
 */
const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };

/** Top-level job ids under `jobs:` (two-space indent). */
const jobs = [...ci.slice(ci.indexOf('\njobs:')).matchAll(/^ {2}([a-z][\w-]*):\s*$/gm)].map((m) => m[1]);

describe('.github/workflows/ci.yml', () => {
  it('has a job for every step of `npm run check`', () => {
    const steps = [...pkg.scripts.check.matchAll(/npm run (\w+)/g)].map((m) => m[1]);
    expect(steps).toEqual(['typecheck', 'test', 'lint', 'build']);
    for (const s of steps) expect(jobs, s).toContain(s);
  });

  it('`npm run typecheck` raises the heap itself, so a bare local run does not OOM', () => {
    expect(pkg.scripts.typecheck).toMatch(/^node --max-old-space-size=\d{4,} \.\/node_modules\/typescript\/bin\/tsc --noEmit$/);
  });

  it('the tests run as complete shards of the same suite', () => {
    const shards = ci.match(/shard: \[([\d, ]+)\]/)?.[1].split(',').map((n) => Number(n.trim()));
    expect(shards).toEqual([1, 2]);
    expect(ci).toContain('npx vitest run --shard=${{ matrix.shard }}/2');
  });

  it('`check` needs every other job and passes only when each one succeeded', () => {
    const others = jobs.filter((j) => j !== 'check');
    expect(ci).toMatch(new RegExp(`needs: \\[${others.join(', ')}\\]`));
    const check = ci.slice(ci.indexOf('\n  check:'));
    expect(check).toContain('if: always()');
    for (const j of others) expect(check).toContain(`test '\${{ needs.${j}.result }}' = success`);
  });

  it('the CI build skips only Next\'s repeat type check, and typecheck covers the route types instead', () => {
    const build = ci.slice(ci.indexOf('\n  build:'), ci.indexOf('\n  check:'));
    expect(build).toContain("NEXT_BUILD_SKIP_TYPECHECK: '1'");
    const typecheck = ci.slice(ci.indexOf('\n  typecheck:'), ci.indexOf('\n  test:'));
    expect(typecheck.indexOf('run: npx next typegen')).toBeGreaterThan(-1);
    expect(typecheck.indexOf('run: npx next typegen')).toBeLessThan(typecheck.indexOf('run: npm run typecheck'));
    const nextConfig = fs.readFileSync('next.config.mjs', 'utf8');
    expect(nextConfig).toContain("ignoreBuildErrors: process.env.NEXT_BUILD_SKIP_TYPECHECK === '1'");
  });

  it('every job restores node_modules on the lockfile key and installs only on a miss', () => {
    const installs = ci.match(/run: npm ci/g)?.length ?? 0;
    const skips = ci.match(/if: steps\.nm\.outputs\.cache-hit != 'true'/g)?.length ?? 0;
    expect(installs).toBe(jobs.length - 1);
    expect(skips).toBe(installs);
  });
});
