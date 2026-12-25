import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * JSON.parse keeps the LAST of two equal keys and says nothing. In messages/en.json and
 * messages/he.json (13K hand- and bot-edited lines each) that means a second "title" in the
 * same block silently replaces the first string, and the parity tests still pass because both
 * files lose the same key. This walks every tracked-style JSON file in the repo and fails on a
 * key repeated inside one object.
 */
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', '.vercel', 'coverage', 'playwright-report', 'test-results']);
const SKIP_FILES = new Set(['package-lock.json']);

function jsonFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.claude')) jsonFiles(path.join(dir, e.name), out);
    } else if (e.name.endsWith('.json') && !SKIP_FILES.has(e.name)) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

/** Returns "a.b.c" paths of keys that appear twice in the same object. Strings are skipped exactly. */
function duplicateKeys(src: string): string[] {
  const dups: string[] = [];
  // One frame per open object/array: the keys seen so far, the path, and the key the next value belongs to.
  const stack: { keys: Set<string> | null; path: string; pending: string | null }[] = [];
  let i = 0;
  const readString = (): string => {
    let j = i + 1;
    let s = '';
    while (src[j] !== '"') {
      if (src[j] === '\\') {
        s += src.slice(j, j + 2);
        j += 2;
      } else {
        s += src[j++];
      }
      if (j >= src.length) throw new Error('unterminated string');
    }
    i = j + 1;
    return s;
  };
  let expectKey = false;
  while (i < src.length) {
    const c = src[i];
    const top = stack[stack.length - 1];
    if (c === '"') {
      const s = readString();
      if (top?.keys && expectKey) {
        const p = top.path ? `${top.path}.${s}` : s;
        if (top.keys.has(s)) dups.push(p);
        top.keys.add(s);
        top.pending = p;
        expectKey = false;
      }
      continue;
    }
    if (c === '{' || c === '[') {
      const p = top ? (top.keys ? (top.pending ?? top.path) : `${top.path}[]`) : '';
      stack.push({ keys: c === '{' ? new Set() : null, path: p, pending: null });
      expectKey = c === '{';
    } else if (c === '}' || c === ']') {
      stack.pop();
      expectKey = false;
    } else if (c === ',') {
      expectKey = Boolean(stack[stack.length - 1]?.keys);
    }
    i++;
  }
  return dups;
}

describe('JSON files have no duplicate keys', () => {
  it('the scanner finds a repeated key and ignores the same key in sibling objects', () => {
    expect(duplicateKeys('{"a":{"x":1,"y":"}\\"x\\"","x":2},"b":{"x":1},"c":[{"x":1},{"x":2}]}')).toEqual(['a.x']);
    expect(duplicateKeys('{"t":"a","t":"b"}')).toEqual(['t']);
    expect(duplicateKeys('{"a":{"t":1},"b":2}')).toEqual([]);
  });

  it('covers the message catalogs', () => {
    const files = jsonFiles(process.cwd()).map((f) => path.relative(process.cwd(), f));
    expect(files).toEqual(expect.arrayContaining([path.join('messages', 'en.json'), path.join('messages', 'he.json')]));
  });

  it('no repo JSON file repeats a key inside one object', () => {
    const found: string[] = [];
    for (const f of jsonFiles(process.cwd())) {
      const src = fs.readFileSync(f, 'utf8');
      JSON.parse(src); // must be valid JSON in the first place
      for (const k of duplicateKeys(src)) found.push(`${path.relative(process.cwd(), f)}: ${k}`);
    }
    expect(found).toEqual([]);
  });
});
