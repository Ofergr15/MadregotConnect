import { describe, expect, it } from 'vitest';
import fs from 'fs';

/**
 * Task 228 / R17: CI runs `npm run check`'s steps. The R17 cost cut (one `verify` job, PR-only
 * test selection, build only when needed) must not drop one: every step of the local `check`
 * script still runs in CI, main still gets all of them in full, and the `check` status fails
 * whenever a job failed.
 */
const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };

/** Top-level job ids under `jobs:` (two-space indent). */
const jobs = [...ci.slice(ci.indexOf('\njobs:')).matchAll(/^ {2}([a-z][\w-]*):\s*$/gm)].map((m) => m[1]);

/** One job's text: from `  <id>:` up to the next top-level job. */
const job = (id: string) => {
  const start = ci.indexOf(`\n  ${id}:`);
  const next = jobs.slice(jobs.indexOf(id) + 1).map((j) => ci.indexOf(`\n  ${j}:`)).find((i) => i > start);
  return ci.slice(start, next ?? ci.length);
};

describe('.github/workflows/ci.yml', () => {
  it('runs every step of `npm run check`', () => {
    const steps = [...pkg.scripts.check.matchAll(/npm run (\w+)/g)].map((m) => m[1]);
    expect(steps).toEqual(['typecheck', 'test', 'lint', 'build']);
    const verify = job('verify');
    expect(verify).toContain('run: npm run typecheck');
    expect(verify).toContain('run: npx eslint .');
    expect(verify).toContain('run: npm run build');
    expect(job('test')).toContain('run: npx vitest run --shard=');
  });

  it('`npm run typecheck` raises the heap itself, so a bare local run does not OOM', () => {
    expect(pkg.scripts.typecheck).toMatch(/^node --max-old-space-size=\d{4,} \.\/node_modules\/typescript\/bin\/tsc --noEmit$/);
  });

  it('main gets the full suite as complete shards: hourly when main moved, on manual runs, or every merge with CI_MAIN=push', () => {
    const shards = ci.match(/shard: \[([\d, ]+)\]/)?.[1].split(',').map((n) => Number(n.trim()));
    expect(shards).toEqual([1, 2]);
    expect(ci).toContain('npx vitest run --shard=${{ matrix.shard }}/2');
    const test = job('test');
    expect(test).toContain("github.event_name == 'workflow_dispatch'");
    expect(test).toContain("(github.event_name == 'push' && vars.CI_MAIN == 'push')");
    expect(test).toContain("(github.event_name == 'schedule' && needs.gate.outputs.run == 'true')");
    expect(ci).toMatch(/schedule:\n {4}- cron: '7 \* \* \* \*'/);
    // The gate skips only a commit that already had a finished scheduled/manual full run.
    const gate = job('gate');
    expect(gate).toContain("if: github.event_name == 'schedule' && vars.CI_MAIN != 'push'");
    expect(gate).toContain('head_sha=${{ github.sha }}');
    expect(gate).toContain('if [ "$N" = "0" ]; then echo "run=true"');
    // Every merge still gets typecheck + lint + build.
    expect(job('verify')).toContain("if: github.event_name != 'schedule'");
  });

  it('a PR runs the selected tests, or the full suite when the plan says so', () => {
    const verify = job('verify');
    expect(verify).toContain("if: github.event_name == 'pull_request' && steps.plan.outputs.tests == 'related'");
    expect(verify).toContain('run: npx vitest run $(cat .ci-tests.txt)');
    expect(verify).toContain("if: github.event_name == 'pull_request' && steps.plan.outputs.tests == 'full'");
    expect(verify).toMatch(/run: npx vitest run\n/);
  });

  it('the build is skipped only when the plan says so (never outside a PR: see ciPlan.test.ts)', () => {
    const build = job('verify').slice(job('verify').indexOf('- name: Build'));
    expect(build).toContain("if: steps.plan.outputs.build == 'true'");
    expect(job('verify')).toContain('run: node scripts/ci-plan.mjs');
  });

  it('`check` needs every other job and fails when any of them failed or was cancelled', () => {
    const others = jobs.filter((j) => j !== 'check');
    expect(ci).toMatch(new RegExp(`needs: \\[${others.join(', ')}\\]`));
    const check = job('check');
    expect(check).toContain('if: failure() || cancelled()');
    expect(check).toContain('exit 1');
  });

  it('the CI build skips only Next\'s repeat type check, and typecheck covers the route types instead', () => {
    const verify = job('verify');
    expect(verify).toContain("NEXT_BUILD_SKIP_TYPECHECK: '1'");
    expect(verify.indexOf('run: npx next typegen')).toBeGreaterThan(-1);
    expect(verify.indexOf('run: npx next typegen')).toBeLessThan(verify.indexOf('run: npm run typecheck'));
    const nextConfig = fs.readFileSync('next.config.mjs', 'utf8');
    expect(nextConfig).toContain("ignoreBuildErrors: process.env.NEXT_BUILD_SKIP_TYPECHECK === '1'");
  });

  it('every job that runs code restores node_modules on the lockfile key and installs only on a miss', () => {
    const codeJobs = jobs.filter((j) => j !== 'check' && j !== 'gate');
    expect(codeJobs).toEqual(['verify', 'test']);
    for (const j of codeJobs) {
      expect(job(j), j).toContain('run: npm ci');
      expect(job(j), j).toContain("if: steps.nm.outputs.cache-hit != 'true'");
    }
    expect(ci.match(/run: npm ci/g)?.length).toBe(codeJobs.length);
  });

  it('a newer PR push cancels the older run, a merge never cancels the hourly run, and docs-only changes do not start CI', () => {
    expect(ci).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(ci).toContain("group: ci-${{ github.event_name == 'schedule' && 'hourly' || github.event.pull_request.number || github.ref }}");
    expect(ci).toMatch(/push:\n {4}branches: \[main\]/);
    expect(ci.match(/paths-ignore:/g)?.length).toBe(2);
    for (const p of ["'docs/**'", "'design/**'", "'**/*.md'"]) expect(ci.split(p).length - 1).toBe(2);
    // Code and config are never ignored.
    expect(ci).not.toMatch(/paths-ignore:[\s\S]*'src\//);
  });
});
