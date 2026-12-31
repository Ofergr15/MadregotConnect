#!/usr/bin/env node
/**
 * npm run test:profile — runs the unit suite once and prints where the time went: loading modules or
 * running tests, the slowest files and tests, and the tests that sit out a real time limit (task 109).
 * Use it when `npm test` starts to drag: the first rows are where the time went.
 *
 *   npm run test:profile            # top 15
 *   npm run test:profile -- 50      # top 50
 *
 * "real wait": the test took a round half second, 0.5 s and up. That is nearly always a time limit in the code
 * that ran out on the real clock. Give the limit as a parameter, or move the clock with vi.useFakeTimers().
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const top = Number(process.argv[2]) || 15;
const out = join(tmpdir(), `vitest-profile-${process.pid}.json`);
const reporter = join(import.meta.dirname, 'test-profile-reporter.mjs');
const t0 = Date.now();
const run = spawnSync('npx', ['vitest', 'run', `--reporter=${reporter}`], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TEST_PROFILE_OUT: out } });
const wall = (Date.now() - t0) / 1000;

const files = JSON.parse(readFileSync(out, 'utf8')).map((f) => ({ ...f, file: f.file.replace(`${process.cwd()}/`, '') }));
rmSync(out);
const tests = files.flatMap((f) => f.tests.map((t) => ({ ...t, file: f.file })));
/** The time limit a test waited out, in seconds, or 0. A timer never fires early and seldom more than 5% late. */
const waited = (ms) => { const n = Math.floor((ms + 1) / 500); return n >= 1 && ms - n * 500 <= Math.min(25 * n, 80) ? n / 2 : 0; };
const sum = (list, key) => list.reduce((n, x) => n + x[key], 0) / 1000;
const pad = (n) => String(Math.round(n)).padStart(6);
const slowest = (list, key) => [...list].sort((a, b) => b[key] - a[key]).slice(0, top);

console.log(`\n${tests.length} tests in ${files.length} files, ${wall.toFixed(1)} s on the clock (exit ${run.status})`);
console.log(`Added up over all workers: loading ${sum(files, 'load').toFixed(0)} s, DOM ${sum(files, 'env').toFixed(0)} s, tests ${sum(files, 'run').toFixed(0)} s\n`);
console.log('Slowest files (ms): tests, loading');
for (const f of slowest(files, 'run')) console.log(`${pad(f.run)} ${pad(f.load)}  ${f.file}`);
console.log('\nSlowest to load (ms):');
for (const f of slowest(files, 'load')) console.log(`${pad(f.load)}  ${f.file}`);
console.log('\nSlowest tests (ms):');
for (const t of slowest(tests, 'ms')) console.log(`${pad(t.ms)}  ${waited(t.ms) ? `real wait ${waited(t.ms)} s  ` : ''}${t.file} › ${t.title.slice(0, 90)}`);
const waits = tests.filter((t) => waited(t.ms));
console.log(`\nReal waits: ${waits.length} tests, ${sum(waits, 'ms').toFixed(0)} s in ${new Set(waits.map((t) => t.file)).size} files`);
process.exit(run.status ?? 1);
