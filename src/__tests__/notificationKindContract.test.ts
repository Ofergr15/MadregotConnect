import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';

/**
 * Q-010 (gaps-notifications #2): the push is muted by the `category:` its send site passes, the
 * badge and inbox by KIND_CATEGORY[kind]. When the two disagree a muted member still sees the
 * badge climb. Contract: every object literal in src/ that carries both a literal `kind:` and a
 * literal `category:` at its own top level has a KIND_CATEGORY row with that category.
 *
 * Kinds sent with NO category are never muted on either side and are out of scope here.
 */

/** One kind, two audiences, two categories — the map holds the member/coach side on purpose. */
const KNOWN_SPLIT: Record<string, string> = {
  // Members: 'program' (plan-builder publish, kind picked by a ternary so the scan sees only the
  // staff copy); staff: 'management'. Unmapped, so neither side's badge is muted — as before.
  plan_changed: 'pre-existing; one kind for two audiences (plan-builder/server.ts)',
  // The runner's coaches: 'coach' (workout-feedback route); the routed staff list: 'management'.
  feedback_alert: 'pre-existing; one kind for two audiences (workout-feedback route)',
};

function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (n === '__tests__' || n === 'node_modules') continue;
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

/** The `{ … }` literal that directly encloses position i. */
function enclosing(s: string, i: number): string {
  let d = 0; let a = i;
  while (a > 0) { const c = s[--a]; if (c === '}') d++; else if (c === '{') { if (d === 0) break; d--; } }
  d = 0; let b = a;
  for (; b < s.length; b++) { const c = s[b]; if (c === '{') d++; else if (c === '}' && --d === 0) break; }
  return s.slice(a, b + 1);
}

/** A literal `key: 'value'` at the object's own top level (not inside a nested call or object). */
function topLevel(obj: string, key: string): string | null {
  let d = 0;
  const re = new RegExp(`[{}()\\[\\]]|\\b${key}: '([a-z_]+)'`, 'g');
  for (let m = re.exec(obj); m; m = re.exec(obj)) {
    const t = m[0];
    if ('{(['.includes(t)) d++;
    else if ('})]'.includes(t)) d--;
    else if (d === 1) return m[1];
  }
  return null;
}

function sendSites(): Array<{ kind: string; category: string; file: string }> {
  const root = join(process.cwd(), 'src');
  const out: Array<{ kind: string; category: string; file: string }> = [];
  for (const f of files(root)) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\bkind: '([a-z_]+)'/g)) {
      const obj = enclosing(s, m.index!);
      if (topLevel(obj, 'kind') !== m[1]) continue;
      const category = topLevel(obj, 'category');
      if (category) out.push({ kind: m[1], category, file: f.slice(root.length + 1) });
    }
  }
  return out;
}

describe('notification kinds: badge category = push category', () => {
  const sites = sendSites();

  it('finds the send sites (the scan is not silently empty)', () => {
    expect(sites.length).toBeGreaterThan(40);
    expect(sites.some((x) => x.kind === 'meetup_posted')).toBe(true);
  });

  it('every kind sent with a category has a KIND_CATEGORY row with that category', () => {
    const wrong = sites
      .filter((x) => !(x.kind in KNOWN_SPLIT))
      .filter((x) => KIND_CATEGORY[x.kind] !== x.category)
      .map((x) => `${x.kind}: sent as '${x.category}' in ${x.file}, mapped '${KIND_CATEGORY[x.kind] ?? '(none)'}'`);
    expect(wrong).toEqual([]);
  });

  it('a split kind is mapped to at most one of its categories, or not at all', () => {
    for (const k of Object.keys(KNOWN_SPLIT)) {
      const cats = new Set(sites.filter((x) => x.kind === k).map((x) => x.category));
      if (KIND_CATEGORY[k]) expect([...cats], k).toContain(KIND_CATEGORY[k]);
    }
  });
});
