import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The session review pages take their direction from <html dir> (the locale), never a forced rtl:
// in English a forced rtl puts question marks and full stops at the start of the line.
describe('session review pages direction', () => {
  for (const page of ['session-review', 'session-reviews']) {
    it(`${page} does not hardcode a right-to-left direction`, () => {
      const src = readFileSync(join(process.cwd(), `src/app/(app)/dashboard/${page}/page.tsx`), 'utf8');
      expect(src).not.toMatch(/dir=["']rtl["']/);
    });
  }
});
