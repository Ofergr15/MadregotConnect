import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { LEAKY, SETS_TZ, helpersOf, splitTestPools } from '../../vitest.pools';

/**
 * Task 229: the speed split (vitest.pools.ts) must never lose a test. Every test file
 * the include glob would have run lands in exactly one of the two projects, and the
 * shared (un-isolated) project only holds files that cannot leak state.
 */
const ROOT = process.cwd();
const pools = splitTestPools(ROOT);

/** An independent walk, so a bug in the pools module can't hide itself. */
function everyTestFile(): string[] {
  return (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[])
    .map((f) => `src/${f.split(path.sep).join('/')}`)
    .filter((f) => !f.includes('/node_modules/') && /\.(test|spec)\.tsx?$/.test(f))
    .sort();
}

describe('test pools (vitest.pools.ts)', () => {
  it('cover every test file exactly once', () => {
    const seen = [...pools.shared, ...pools.isolated, ...pools.forked].sort();
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(everyTestFile());
    expect(pools.all.slice().sort()).toEqual(seen);
  });

  it('this file is itself counted', () => {
    expect(pools.all).toContain('src/__tests__/testPools.test.ts');
  });

  it('the shared pool only holds files with no mocks, env, globals or DOM', () => {
    const leaky = pools.shared.filter((f) => LEAKY.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(leaky).toEqual([]);
  });

  it('a file that mocks, stubs env or opts out goes to the isolated pool', () => {
    for (const src of ["vi.mock('x')", 'process.env.X = 1', '// @isolate', 'window.foo', 'globalThis.fetch = f']) {
      expect(LEAKY.test(src)).toBe(true);
    }
    expect(LEAKY.test("import { expect } from 'vitest'; expect(1).toBe(1);")).toBe(false);
    const all = splitTestPools(ROOT, () => "vi.mock('x')");
    expect(all.shared).toEqual([]);
    expect(all.isolated.length).toBe(pools.all.length);
  });

  it('a file whose helper mocks is isolated too, though it has no mock of its own', () => {
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const file = 'src/__tests__/groupSendsChatTags.test.ts';
    expect(LEAKY.test(read(file))).toBe(false);
    expect(pools.isolated).toContain(file);
    const mocks = pools.shared.filter((f) => helpersOf(path.join(ROOT, f), (p) => fs.readFileSync(p, 'utf8')).some((h) => LEAKY.test(fs.readFileSync(h, 'utf8'))));
    expect(mocks).toEqual([]);
  });

  it('a file that sets process.env.TZ runs forked (a worker thread cannot change Date\'s zone)', () => {
    expect(SETS_TZ.test("process.env.TZ = 'Asia/Jerusalem';")).toBe(true);
    expect(SETS_TZ.test('const tz = process.env.TZ;')).toBe(false);
    expect(pools.forked).toContain('src/__tests__/weekStart.test.ts');
    expect(pools.forked.filter((f) => pools.isolated.includes(f) || pools.shared.includes(f))).toEqual([]);
  });
});
