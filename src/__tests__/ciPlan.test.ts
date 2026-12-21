import { describe, expect, it } from 'vitest';
import fs from 'fs';
import { isRepoReader, needsBuild, needsFullTests, plan, repoReaderTests } from '../../scripts/ci-plan.mjs';

/**
 * R17: scripts/ci-plan.mjs decides what a CI run skips. Every skip is a PR-only saving; main and
 * manual runs always build and run the full suite, and anything unknown falls back to everything.
 */
const related = () => ['src/__tests__/a.test.ts'];

describe('scripts/ci-plan.mjs', () => {
  it('outside a PR: always the build and the full suite', () => {
    for (const event of ['push', 'workflow_dispatch']) {
      expect(plan({ event, files: ['src/__tests__/a.test.ts'], testsMode: 'related', related })).toEqual({ build: true, tests: 'full', list: [] });
      expect(plan({ event, files: null, testsMode: 'related', related })).toEqual({ build: true, tests: 'full', list: [] });
    }
  });

  it('a PR whose changes are unknown gets everything', () => {
    expect(plan({ event: 'pull_request', files: null, testsMode: 'related', related })).toEqual({ build: true, tests: 'full', list: [] });
  });

  it('a test-only or lib-only PR skips the build and runs the selected tests', () => {
    for (const files of [['src/__tests__/x.test.ts'], ['src/lib/plans/plan-status.ts', 'src/__tests__/x.test.ts']]) {
      expect(plan({ event: 'pull_request', files, testsMode: 'related', related })).toEqual({ build: false, tests: 'related', list: related() });
    }
  });

  it('a PR touching routes, config, dependencies, messages or public assets builds', () => {
    for (const f of ['src/app/api/feed/route.ts', 'src/app/(app)/page.tsx', 'next.config.mjs', 'package.json', 'package-lock.json',
      'messages/he.json', 'public/sw.js', 'src/middleware.ts', 'tsconfig.json', 'vercel.json', '.github/workflows/ci.yml']) {
      expect(needsBuild([f]), f).toBe(true);
    }
    for (const f of ['src/lib/x.ts', 'src/__tests__/x.test.ts', 'docs/ci.md', 'supabase/migrations/1_x.sql']) expect(needsBuild([f]), f).toBe(false);
  });

  it('a PR touching the test toolchain runs the full suite', () => {
    for (const f of ['package-lock.json', 'vitest.config.ts', 'vitest.pools.ts', 'tsconfig.json', '.nvmrc', '.github/workflows/ci.yml', 'scripts/ci-plan.mjs']) {
      expect(needsFullTests([f]), f).toBe(true);
      expect(plan({ event: 'pull_request', files: [f], testsMode: 'related', related }).tests, f).toBe('full');
    }
    expect(needsFullTests(['src/lib/x.ts', 'src/__tests__/helpers/roleGateMatrix.ts'])).toBe(false);
  });

  it('CI_PR_TESTS=full, or a failed selection, runs the full suite', () => {
    expect(plan({ event: 'pull_request', files: ['src/lib/x.ts'], testsMode: 'full', related }).tests).toBe('full');
    expect(plan({ event: 'pull_request', files: ['src/lib/x.ts'], testsMode: 'related', related: () => null }).tests).toBe('full');
  });

  it('tests that read the repo are always in the selection', () => {
    expect(isRepoReader("import fs from 'fs';")).toBe(true);
    expect(isRepoReader("import { readFileSync } from 'node:fs';")).toBe(true);
    expect(isRepoReader("import { execSync } from 'child_process';")).toBe(true);
    expect(isRepoReader('const m = await import(path);')).toBe(true);
    expect(isRepoReader("const m = await import('@/lib/x');")).toBe(false);
    expect(isRepoReader("import { x } from '@/lib/x';")).toBe(false);
    const readers = repoReaderTests(process.cwd());
    expect(readers).toContain('src/__tests__/ciWorkflow.test.ts');
    expect(readers).toContain('src/__tests__/ciPlan.test.ts');
    for (const f of readers.slice(0, 50)) expect(fs.existsSync(f), f).toBe(true);
  });
});
