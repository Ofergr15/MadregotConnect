import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const under = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? under(`${dir}/${e.name}`) : e.name.endsWith('.tsx') ? [`${dir}/${e.name}`] : []);

/** A size below 12 px: the two small classes, a size in brackets, or a number on a chart. */
const SMALL = /\btext-[23]xs\b|\btext-\[(?:\d|1[01])(?:\.\d+)?px\]|fontSize[=:]\s*\{?\s*['"]?(?:\d|1[01])(?:\.\d+)?(?![\d.])/g;

/** Numbers in a ring or a chart that are also written in full beside it. */
const STAYS: Record<string, number> = {
  'src/components/academy/AcademyMyView.tsx': 1, // the match number in the 38 px ring
  'src/components/academy/ImprovementChart.tsx': 1, // the paces along the side, in the table below
};

describe('letters in the academy', () => {
  const files = [...under('src/components/academy'), ...under('src/app/(app)/dashboard/academy')];
  it('are 12 px at least', () => {
    expect(files.length).toBeGreaterThan(50);
    const found = Object.fromEntries(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8').match(SMALL)?.length ?? 0] as const).filter(([, n]) => n > 0));
    expect(found).toEqual(STAYS);
  });
  it('the check sees a small size in each way it is written', () => {
    for (const s of ['text-2xs', 'text-3xs', 'text-[11px]', 'text-[9.5px]', 'fontSize: 11,', 'fontSize={9.5}', "fontSize: '10px'"]) expect(s.match(SMALL), s).not.toBeNull();
    for (const s of ['text-xs', 'text-[12.5px]', 'text-[15px]', 'fontSize: 12', 'fontSize={110}']) expect(s.match(SMALL), s).toBeNull();
  });
});
