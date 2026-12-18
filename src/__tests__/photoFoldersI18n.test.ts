import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const src = readFileSync('src/components/content/PhotoFolders.tsx', 'utf8');
const used = [...src.matchAll(/\bt\(\s*['`]([A-Za-z_]+)(\$\{[^}]*\})?['`]/g)].map((m) => m[1]);

describe('PhotoFolders i18n', () => {
  const heNs = (he as unknown as Record<string, Record<string, string>>).photoFolders;
  const enNs = (en as unknown as Record<string, Record<string, string>>).photoFolders;

  it('has the same keys in both languages', () => {
    expect(Object.keys(enNs).sort()).toEqual(Object.keys(heNs).sort());
  });

  it('defines every key the component reads (dynamic prefixes included)', () => {
    const keys = Object.keys(heNs);
    for (const k of used) expect(keys.some((x) => x === k || x.startsWith(k)), k).toBe(true);
    expect(keys).toContain('day6');
    expect(keys).toContain('kind_event');
    expect(keys).toContain('source_manual');
  });

  it('keeps the interpolation placeholders aligned between languages', () => {
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of Object.keys(heNs)) expect(ph(enNs[k]), k).toBe(ph(heNs[k]));
  });
});
