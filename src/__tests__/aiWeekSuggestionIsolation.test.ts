import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { fileURLToPath } from 'url';

/**
 * Owner item 15: an AI week suggestion is a coach's DRAFT and is never visible to runners. Pinned
 * structurally (the behaviour is in aiWeekSuggestion.test.ts):
 *  1. only lib/coach/ai-week-suggestion-server.ts (+ the pure module, for the constant) names
 *     `week_suggestion_items`;
 *  2. only the three staff routes under app/api/coach/week-suggestion/ai import those modules;
 *  3. each handler gates through `aiSuggestGate` first, which is suggestGate → requireStaffCaller;
 *  4. no runner-facing area mentions the table or the modules.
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

const LIB_SERVER = 'lib/coach/ai-week-suggestion-server.ts';
const LIB_PURE = 'lib/coach/ai-week-suggestion.ts';
const ROUTES = [
  'app/api/coach/week-suggestion/ai/route.ts',
  'app/api/coach/week-suggestion/ai/items/[id]/route.ts',
  'app/api/coach/week-suggestion/ai/approve/route.ts',
];

describe('week_suggestion_items is staff-only by construction', () => {
  it('only the AI suggestion modules name the table, and only the server module queries it', () => {
    expect(all.filter((f) => /week_suggestion_items/.test(f.text)).map((f) => f.path).sort()).toEqual([LIB_SERVER, LIB_PURE].sort());
    expect(all.filter((f) => f.path !== LIB_PURE && /WEEK_SUGGESTION_ITEMS_TABLE/.test(f.text)).map((f) => f.path)).toEqual([LIB_SERVER]);
  });

  it('only the three staff routes import the AI suggestion modules', () => {
    const importers = all
      .filter((f) => f.path !== LIB_SERVER && /(@\/lib\/coach\/|\.\/)ai-week-suggestion(-server)?['"]/.test(f.text))
      .map((f) => f.path).sort();
    expect(importers).toEqual([...ROUTES].sort());
  });

  it('every handler gates on aiSuggestGate first; aiSuggestGate is suggestGate (requireStaffCaller) with the AI flag', () => {
    for (const r of ROUTES) {
      const text = readFileSync(join(SRC, r), 'utf8');
      const handlers = [...text.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)].length;
      const gated = [...text.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)[^{]*\{\n\s*const g = await aiSuggestGate\(/g)].length;
      expect({ r, gated }).toEqual({ r, gated: handlers });
    }
    const server = readFileSync(join(SRC, LIB_SERVER), 'utf8');
    expect(server).toMatch(/export const aiSuggestGate = [\s\S]*?suggestGate\(request, \{ \.\.\.opts, feature: AI_WEEK_SUGGEST_FEATURE \}\)/);
    expect(readFileSync(join(SRC, 'lib/coach/week-suggestion-server.ts'), 'utf8')).toMatch(/export async function suggestGate[\s\S]*?await requireStaffCaller\(request\)/);
  });

  it('no runner-facing area mentions AI suggestions', () => {
    const runnerFacing = all.filter((f) => /^app\/api\/(feed|plans|athletes|packs|week-story|watch|device|me|today|program-weeks|public|dashboard|garmin|push)\//.test(f.path));
    expect(runnerFacing.length).toBeGreaterThan(10);
    expect(runnerFacing.filter((f) => /ai-week-suggestion|week_suggestion_items/i.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
