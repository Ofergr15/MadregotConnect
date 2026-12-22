import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The workout feedback page used to force dir="rtl" on every element, so in English
// the question marks and full stops landed at the start of the line
// ("?How was your workout"). It must take its direction from <html dir>, which the
// root layout sets from the locale (he = rtl, en = ltr).
describe('workout feedback page direction', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/(app)/dashboard/feedback/page.tsx'), 'utf8');

  it('does not hardcode a right-to-left direction', () => {
    expect(src).not.toMatch(/dir=["']rtl["']/);
  });

  it('the root layout sets the direction from the locale', () => {
    const layout = readFileSync(join(process.cwd(), 'src/app/layout.tsx'), 'utf8');
    expect(layout).toMatch(/const dir = locale === 'he' \? 'rtl' : 'ltr'/);
    expect(layout).toMatch(/<html lang=\{locale\} dir=\{dir\}/);
  });
});
