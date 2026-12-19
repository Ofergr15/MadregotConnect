import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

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

const navKey = Object.fromEntries(
  [...block('const TAB_NAV_KEY', '\n};').matchAll(/'([^']+)': '([^']+)'/g)].map((m) => [m[1], m[2]]),
);

describe('settings tab labels', () => {
  const tabs = [...new Set([...tabKeys('allTabs'), ...tabKeys('allMobileTabs')])];

  it('finds the tabs', () => {
    expect(tabs).toContain('plan/new');
    expect(tabs).toContain('practice');
  });

  it.each([['en', en.nav], ['he', he.nav]] as const)('every tab has a nav name in %s', (_locale, nav) => {
    const names = nav as Record<string, string>;
    expect(tabs.filter((tab) => !names[navKey[tab] ?? tab])).toEqual([]);
  });
});
