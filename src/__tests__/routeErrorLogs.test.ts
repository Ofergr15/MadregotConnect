// Our server says the code of an error in its log, never the whole error: it can carry a row, an address or an answer's body.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const WHOLE = /console\.(?:error|warn|info|log)\((?:[^;\n]*,)\s*(?:e|err|error|\w+Err(?:or)?|\w+\.error)\s*\)/;
/** Changed in work of their own: signing in and up, a day of a plan, paces. */
const LATER = [/^app\/api\/academy\/day-plan\//, /sign-?up/i, /^app\/api\/auth\//, /^lib\/auth\//, /^lib\/pace-band\//];
/** The browser's own console, and an example in a comment. */
const NOT_LOGS = ['lib/pwa/sw-register.ts', 'lib/observability/error-groups.ts'];

it.each([['app/api', 200], ['lib', 500]])('nothing under src/%s logs a whole error', (dir, atLeast) => {
  const root = join(process.cwd(), 'src', dir);
  const files = (readdirSync(root, { recursive: true }) as string[]).map((f) => `${dir}/${f}`).filter((f) => /\.tsx?$/.test(f) && !NOT_LOGS.includes(f) && !LATER.some((r) => r.test(f)));
  expect(files.length).toBeGreaterThan(atLeast);
  const found = files.flatMap((f) => readFileSync(join(process.cwd(), 'src', f), 'utf8').split('\n').flatMap((l, n) => (WHOLE.test(l) ? [`${f}:${n + 1} ${l.trim()}`] : [])));
  expect(found).toEqual([]);
});
it('the rule finds one', () => {
  expect(WHOLE.test("console.error('[x] failed', err);")).toBe(true);
  expect(WHOLE.test("x.catch((err) => { console.error('[x] failed', err); return []; })")).toBe(true);
  expect(WHOLE.test("console.error('[x] failed', errorCode(err));")).toBe(false);
});
