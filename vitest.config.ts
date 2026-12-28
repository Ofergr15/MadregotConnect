import { defineConfig } from 'vitest/config';
import path from 'path';
import { splitTestPools, TEST_GLOB } from './vitest.pools';

const alias = { '@': path.resolve(__dirname, './src') };

/**
 * Test speed (task 109). Two things keep `npm test` fast as the suite grows:
 *
 * 1. Worker threads, not forked processes: ~880 files each import their own module
 *    graph, and a thread starts and imports cheaper than a child process.
 *
 * 2. Files that cannot leak state run WITHOUT per-file isolation, so their imports
 *    are shared inside a worker instead of re-done per file. "Cannot leak" is decided
 *    from the source, every run: a file is shared only if it never touches `vi.`
 *    (mocks, spies, timers, stubs), `process.env`, globals, or the DOM. Anything else
 *    stays isolated exactly as before. A new test lands in the right pool by itself;
 *    to force a file into the isolated pool, put `// @isolate` anywhere in it.
 *    The split lives in vitest.pools.ts; testPools.test.ts proves no file is lost.
 */
const { shared, forked } = splitTestPools(__dirname);

export default defineConfig({
  resolve: { alias },
  test: {
    globals: true,
    pool: 'threads',
    // A single test slower than this is flagged in the reporter output.
    slowTestThreshold: 500,
    // Before every test file, in every project below (they extend this): the send-approval switch reads as off, so a
    // test of a group send needs no database. The gate's own tests read it for real with vi.unmock.
    setupFiles: ['src/__tests__/helpers/approval-switch-off.ts'],
    projects: [
      { extends: true, test: { name: 'isolated', include: [TEST_GLOB], exclude: [...shared, ...forked] } },
      // Files that set process.env.TZ: a worker thread's env copy never reaches Date (see vitest.pools.ts).
      { extends: true, test: { name: 'forked', include: forked, pool: 'forks' } },
      { extends: true, test: { name: 'shared', include: shared, isolate: false } },
    ],
  },
});
