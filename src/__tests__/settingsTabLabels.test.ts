import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import { PAGES } from '@/components/access/RoleTabs';

/**
 * The tab-permissions matrix in Settings names each tab from the `nav` messages
 * with no fallback, so a tab added without a nav key would print "nav.<key>".
 */
const page = readFileSync(
  fileURLToPath(new URL('../app/(app)/dashboard/settings/page.tsx', import.meta.url)),
  'utf8',
);

function block(start: string, end: string): string {
  const from = page.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  return page.slice(from, page.indexOf(end, from));
}

const tabKeys = (name: string) =>
  [...block(`const ${name} = [`, '\n];').matchAll(/\{ key: '([^']+)'/g)].map((m) => m[1]);

describe('settings tab labels', () => {
  // The website's pages are listed once, in הרשאות; Settings has the mobile tabs.
  const tabs = [...PAGES.map((p) => p.nav), ...tabKeys('allMobileTabs')];

  it('finds the tabs', () => {
    expect(PAGES.map((p) => p.key)).toEqual(expect.arrayContaining(['plan/new', 'photos', 'settings']));
    expect(PAGES).toHaveLength(16);
    expect(tabs).toContain('practice');
  });

  it.each([['en', en.nav], ['he', he.nav]] as const)('every tab has a nav name in %s', (_locale, nav) => {
    const names = nav as Record<string, string>;
    expect(tabs.filter((tab) => !names[tab])).toEqual([]);
  });
});
