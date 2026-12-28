import { existsSync, readdirSync, readFileSync } from 'fs';
import path from 'path';

/**
 * Which test files may share a worker without per-file isolation (task 109, kept
 * honest by task 229). A file is shared only if its source never touches `vi.`
 * (mocks, spies, timers, stubs), `process.env`, globals or the DOM; everything else
 * stays isolated. `// @isolate` anywhere in a file forces it into the isolated pool.
 * The test helpers it imports count as its own source: a mock in a helper is a mock of the test.
 *
 * Pure and synchronous so vitest.config.ts and src/__tests__/testPools.test.ts read
 * the same split: the test proves every file lands in exactly one pool, so no test
 * is ever dropped by the split.
 */
export const LEAKY = /\bvi\.|process\.env|globalThis|\bwindow\b|localStorage|sessionStorage|\bdocument\b|@isolate|jsdom|happy-dom/;
export const TEST_FILE = /\.(test|spec)\.tsx?$/;
/**
 * A file that assigns `process.env.TZ` needs its own process: inside a worker thread the env is a
 * per-thread copy, so the assignment never reaches the timezone Date uses and the test silently
 * runs in the machine's zone (weekStart.test.ts failed in CI exactly that way). Those files run
 * forked, still isolated per file.
 */
export const SETS_TZ = /process\.env\.TZ\s*=[^=]/;
export const TEST_GLOB = 'src/**/*.{test,spec}.{ts,tsx}';

export function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : testFiles(p);
    return TEST_FILE.test(e.name) ? [p] : [];
  });
}

const HELPER = /(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g;
/** The helpers (`__tests__/helpers/`) that a test imports, and those that they import. */
export function helpersOf(file: string, read: (file: string) => string, seen = new Set<string>()): string[] {
  for (const [, to] of read(file).matchAll(HELPER)) {
    const base = path.resolve(path.dirname(file), to);
    const p = ['', '.ts', '.tsx', '/index.ts'].map((e) => base + e).find((f) => /\.tsx?$/.test(f) && existsSync(f));
    if (!p || seen.has(p) || !p.split(path.sep).join('/').includes('/__tests__/helpers/')) continue;
    seen.add(p);
    helpersOf(p, read, seen);
  }
  return [...seen];
}

export interface TestPools {
  /** Every test file, relative to `root`, `/`-separated. */
  all: string[];
  /** Run with `isolate: false`. */
  shared: string[];
  /** Run isolated, exactly as before the split. */
  isolated: string[];
  /** Run isolated in forked processes (pool: forks): files that set process.env.TZ. */
  forked: string[];
}

export function splitTestPools(root: string, read: (file: string) => string = (f) => readFileSync(f, 'utf8')): TestPools {
  const rel = (f: string) => path.relative(root, f).split(path.sep).join('/');
  const files = testFiles(path.join(root, 'src'));
  const shared: string[] = [];
  const isolated: string[] = [];
  const forked: string[] = [];
  for (const f of files) {
    const src = read(f);
    (SETS_TZ.test(src) ? forked : LEAKY.test(src) || helpersOf(f, read).some((h) => LEAKY.test(read(h))) ? isolated : shared).push(rel(f));
  }
  return { all: files.map(rel), shared, isolated, forked };
}
