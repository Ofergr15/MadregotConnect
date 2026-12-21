#!/usr/bin/env node
/**
 * CI plan (R17, design/rel-45.4/ACTIONS-COST.md): what a CI run has to do for the files it changes.
 *
 *   node scripts/ci-plan.mjs --base <sha> [--event pull_request|push] [--tests full|related]
 *
 * Writes `build=true|false`, `tests=full|related` and `count=<n>` to $GITHUB_OUTPUT (stdout when
 * unset) and, for `related`, the test files to run into .ci-tests.txt (one per line).
 *
 * - build: always outside a PR. On a PR only when it touches something `next build` sees and tsc
 *   does not (routes, config, dependencies, messages, public assets). Vercel also builds every PR.
 * - tests on a PR: `related` = every test the changed files can reach through imports (vitest
 *   --changed) PLUS every test that reads the repo itself (fs, child_process, import.meta.glob,
 *   dynamic imports): those see files outside the import graph, so they always run. A PR that
 *   touches the test toolchain (lockfile, vitest/ts config, this script, ci.yml) gets the full suite.
 *   Main and manual runs always run the full suite. `--tests full` (repo variable CI_PR_TESTS=full)
 *   turns the selection off.
 * Anything this script cannot work out (no base, git error, vitest list error) falls back to
 * build=true / tests=full.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Paths `next build` checks beyond tsc + eslint. */
export const BUILD_PATHS =
  /^(next\.config\.|package(-lock)?\.json$|tsconfig[^/]*\.json$|\.nvmrc$|vercel\.json$|postcss\.config\.|tailwind\.config\.|sentry\.|src\/app\/|src\/middleware\.|src\/instrumentation|src\/i18n\/|messages\/|public\/|\.github\/workflows\/ci\.yml$|scripts\/ci-plan\.mjs$)/;

/** Paths that change how every test runs: the whole suite, not a selection. */
export const TEST_INFRA_PATHS =
  /^(package(-lock)?\.json$|\.nvmrc$|tsconfig[^/]*\.json$|vitest\.[^/]+$|\.github\/workflows\/ci\.yml$|scripts\/ci-plan\.mjs$)/;

/** A test that reads the repo (not only what it imports). Broad on purpose: a false hit only costs time. */
export const REPO_READER =
  /from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs|child_process|import\.meta\.glob|\bimport\(\s*[^'"\s)]|readFileSync|readdirSync|existsSync|statSync/;

export const TEST_FILE = /\.(test|spec)\.tsx?$/;

export function needsBuild(files) {
  return files.some((f) => BUILD_PATHS.test(f));
}

export function needsFullTests(files) {
  return files.some((f) => TEST_INFRA_PATHS.test(f));
}

export function isRepoReader(source) {
  return REPO_READER.test(source);
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p);
    return TEST_FILE.test(e.name) ? [p] : [];
  });
}

/** Every test file under src/ that reads the repo, `/`-separated and relative to `root`. */
export function repoReaderTests(root) {
  return walk(path.join(root, 'src'))
    .filter((f) => isRepoReader(readFileSync(f, 'utf8')))
    .map((f) => path.relative(root, f).split(path.sep).join('/'))
    .sort();
}

/** The plan for a list of changed files. `related` is called only when a selection is wanted. */
export function plan({ event, files, testsMode, related }) {
  const pr = event === 'pull_request';
  const build = !pr || files === null || needsBuild(files);
  if (!pr || testsMode === 'full' || files === null || needsFullTests(files)) return { build, tests: 'full', list: [] };
  const list = related();
  if (list === null) return { build, tests: 'full', list: [] };
  return { build, tests: 'related', list };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function changedFiles(base) {
  if (!base) return null;
  try {
    return execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

function vitestRelated(root, base) {
  try {
    const out = execFileSync('npx', ['vitest', 'list', '--filesOnly', '--json', '--changed', base], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const json = JSON.parse(out.slice(out.indexOf('[')));
    return json.map((t) => path.relative(root, t.file).split(path.sep).join('/'));
  } catch (e) {
    console.error(`vitest list --changed failed, running the full suite: ${e.message}`);
    return null;
  }
}

function main() {
  const root = process.cwd();
  const base = arg('base');
  const event = arg('event') ?? process.env.GITHUB_EVENT_NAME ?? 'push';
  const testsMode = arg('tests') === 'full' ? 'full' : 'related';
  const files = changedFiles(base);
  const result = plan({
    event,
    files,
    testsMode,
    related: () => {
      const reached = vitestRelated(root, base);
      if (reached === null) return null;
      const changedTests = files.filter((f) => TEST_FILE.test(f) && f.startsWith('src/'));
      return [...new Set([...reached, ...changedTests, ...repoReaderTests(root)])]
        .filter((f) => { try { readFileSync(f); return true; } catch { return false; } })
        .sort();
    },
  });
  if (result.tests === 'related') writeFileSync('.ci-tests.txt', result.list.join('\n') + '\n');
  const lines = [`build=${result.build}`, `tests=${result.tests}`, `count=${result.list.length}`];
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  console.log(`changed files: ${files === null ? 'unknown' : files.length}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### CI plan\n- changed files: ${files === null ? 'unknown' : files.length}\n- build: ${result.build}\n- tests: ${result.tests}${result.tests === 'related' ? ` (${result.list.length} files)` : ''}\n`,
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) main();
