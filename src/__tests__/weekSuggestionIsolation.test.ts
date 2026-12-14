import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { fileURLToPath } from 'url';

/**
 * Item 12 (option a): a week suggestion is a coach's DRAFT and is never visible to runners.
 * Pinned structurally, so a later route can't start reading drafts by accident:
 *  1. the only source file that names the `week_suggestions` table is lib/coach/week-suggestion-server.ts
 *     (plus the pure module, for the table-name constant, and the migration);
 *  2. the only files that import those two modules are the three staff routes under
 *     app/api/coach/week-suggestion (and the tests);
 *  3. each of those routes gates through `suggestGate`, which is `requireStaffCaller` — runners get 403
 *     (behaviour: weekSuggestion.test.ts).
 * The behavioural half of "runners never see a draft": building one writes nothing to weekly_plans, and the
 * approve writes the week as a draft that every runner read skips until the coach sends it
 * (lib/plans/plan-status.ts) — also in weekSuggestion.test.ts.
 */

const SRC = fileURLToPath(new URL('..', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' || name === '__tests__' ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

const rel = (p: string) => relative(SRC, p).split(sep).join('/');
const all = files(SRC).map((p) => ({ path: rel(p), text: readFileSync(p, 'utf8') }));

const LIB_SERVER = 'lib/coach/week-suggestion-server.ts';
const LIB_PURE = 'lib/coach/week-suggestion.ts';
const ROUTES = [
  'app/api/coach/week-suggestion/route.ts',
  'app/api/coach/week-suggestion/[id]/route.ts',
  'app/api/coach/week-suggestion/[id]/approve/route.ts',
];

describe('week_suggestions is staff-only by construction', () => {
  it('only the week-suggestion modules name the table', () => {
    const naming = all.filter((f) => /week_suggestions/.test(f.text)).map((f) => f.path).sort();
    expect(naming).toEqual([LIB_SERVER, LIB_PURE].sort());
    // The server module reads it through the constant, never a literal elsewhere.
    expect(readFileSync(join(SRC, LIB_SERVER), 'utf8')).toMatch(/from\(WEEK_SUGGESTIONS_TABLE\)/);
  });

  it('the table-name constant is used by the server module only', () => {
    const users = all.filter((f) => f.path !== LIB_PURE && /WEEK_SUGGESTIONS_TABLE/.test(f.text)).map((f) => f.path);
    expect(users).toEqual([LIB_SERVER]);
  });

  it('only the three staff routes import the week-suggestion modules', () => {
    const importers = all
      .filter((f) => f.path !== LIB_SERVER && /@\/lib\/coach\/week-suggestion(-server)?['"]/.test(f.text))
      .map((f) => f.path).sort();
    expect(importers).toEqual([...ROUTES].sort());
    for (const r of ROUTES) expect(r.startsWith('app/api/coach/')).toBe(true);
  });

  it('every one of them gates on suggestGate first, and suggestGate is requireStaffCaller', () => {
    for (const r of ROUTES) {
      const text = readFileSync(join(SRC, r), 'utf8');
      for (const m of text.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)[^{]*\{\n\s*const g = await suggestGate\(/g)) expect(m[1]).toBeTruthy();
      const handlers = [...text.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)].length;
      const gated = [...text.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)[^{]*\{\n\s*const g = await suggestGate\(/g)].length;
      expect({ r, gated }).toEqual({ r, gated: handlers });
    }
    const server = readFileSync(join(SRC, LIB_SERVER), 'utf8');
    expect(server).toMatch(/export async function suggestGate[\s\S]*?await requireStaffCaller\(request\)/);
  });

  it('no runner-facing area (feed, plans read, athletes, packs, week-story, watch, device) mentions suggestions', () => {
    const runnerFacing = all.filter((f) => /^app\/api\/(feed|plans|athletes|packs|week-story|watch|device|me|today|program-weeks|public)\//.test(f.path));
    expect(runnerFacing.length).toBeGreaterThan(10);
    expect(runnerFacing.filter((f) => /week[_-]suggestion/i.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
