import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IOS_CONTRACT } from './helpers/ios-contract';

/**
 * Task 233: every route the iOS app calls has a contract.
 *
 * docs/contracts/ios-called-routes.json is the list, collected read-only from the
 * Swift clients and ios/docs on branches native-ios and u21-native (ios/ is not
 * read at test time — it lives on other branches). Each entry either names its
 * contract in ios-routes.json or says why it has none. A contract nobody calls
 * fails too, so the two files cannot drift apart.
 *
 * docs/contracts/ios-called-routes.d/*.json adds entries in the same shape — one file
 * per PR that adds contracts (round 16 on), so parallel PRs don't all edit one list.
 */

interface Called { method: string; path: string; source: string; contract?: string; excluded?: string }
const read = (file: string): Called[] => JSON.parse(readFileSync(file, 'utf8')).called;
const FRAGMENTS = join(process.cwd(), 'docs/contracts/ios-called-routes.d');
const CALLED: Called[] = [
  ...read(join(process.cwd(), 'docs/contracts/ios-called-routes.json')),
  ...(existsSync(FRAGMENTS) ? readdirSync(FRAGMENTS).filter((f) => f.endsWith('.json')).sort().flatMap((f) => read(join(FRAGMENTS, f))) : []),
];

describe('iOS-called routes ↔ contracts', () => {
  it('the list is not empty and every entry names a source', () => {
    expect(CALLED.length).toBeGreaterThan(30);
    for (const c of CALLED) expect(c.source, `${c.method} ${c.path}`).toBeTruthy();
  });

  it('every called route has a contract or a stated reason for having none (never both)', () => {
    const bad = CALLED.filter((c) => !!c.contract === !!c.excluded).map((c) => `${c.method} ${c.path}`);
    expect(bad).toEqual([]);
  });

  it.each(CALLED.filter((c) => c.contract).map((c) => [c.contract!, c] as const))('%s exists and matches the called method + path', (id, c) => {
    const route = IOS_CONTRACT.routes[id];
    expect(route, `no contract "${id}" in docs/contracts/ios-routes.json`).toBeDefined();
    expect(`${route.method} ${route.path}`).toBe(`${c.method} ${c.path}`);
  });

  it('every contract belongs to a called route, and none is listed twice', () => {
    const ids = CALLED.flatMap((c) => (c.contract ? [c.contract] : []));
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(IOS_CONTRACT.routes).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('a contracted route is never also excluded', () => {
    const contracted = new Set(CALLED.filter((c) => c.contract).map((c) => `${c.method} ${c.path}`));
    expect(CALLED.filter((c) => c.excluded && contracted.has(`${c.method} ${c.path}`))).toEqual([]);
  });
});
