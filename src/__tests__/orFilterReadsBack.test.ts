import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { NOT_APPROVED, NOT_REMOVED } from '@/lib/auth/account-inactive';

/**
 * PostgREST runs an `.or()` filter of a write also on the rows that the write hands back. When the
 * `.select(...)` after it leaves out a column of the filter, the whole write fails with
 * `42703 column athletes.status does not exist`. Mocked clients know nothing of it, so the join link failed
 * for everybody while every test passed. (`.eq()` and the other plain filters are not run twice.)
 */
const ROOT = join(process.cwd(), 'src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return e.name === '__tests__' ? [] : files(path);
  return /\.tsx?$/.test(e.name) ? [path] : [];
});

const columnsOf = (filter: string) => {
  const text = filter.replace('NOT_REMOVED', NOT_REMOVED).replace('NOT_APPROVED', NOT_APPROVED);
  return [...new Set([...text.matchAll(/([a-z_]+)\.(?:not\.)?(?:is|eq|neq|lt|lte|gt|gte|in)\./g)].map((m) => m[1]))];
};

/** Every `.or(filter)` with a `.select(columns)` after it in the same chain. On a read the select comes first. */
export function orsReadBack(source: string): Array<{ filter: string; select: string; line: number }> {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Array<{ filter: string; select: string; line: number }> = [];
  // `write = write.or(...)` and a `write.select(...)` further down: the select of that variable.
  const kept = new Map<string, { filter: string; line: number }>();
  const named = (v: ts.Identifier) => {
    let fn: ts.Node = v;
    while (fn.parent && !ts.isFunctionLike(fn)) fn = fn.parent;
    return `${fn.pos}:${v.text}`;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.arguments.length) {
      const { name, expression: on } = node.expression;
      const line = file.getLineAndCharacterOfPosition(name.getStart()).line + 1;
      if (name.text === 'or') {
        const filter = node.arguments[0].getText();
        let at: ts.Node = node;
        for (;;) {
          const up: ts.Node = at.parent;
          if (ts.isCallExpression(up) && up.expression === at && ts.isPropertyAccessExpression(at) && at.name.text === 'select') {
            found.push({ filter, select: up.arguments[0]?.getText() ?? '*', line });
            break;
          }
          const through = ts.isPropertyAccessExpression(up) || ts.isParenthesizedExpression(up) || ts.isConditionalExpression(up)
            || ts.isCallExpression(up); // also as an argument: whileSame(write.or(...), asked).select(...)
          if (!through) {
            if (ts.isBinaryExpression(up) && ts.isIdentifier(up.left)) kept.set(named(up.left), { filter, line });
            break;
          }
          at = up;
        }
      }
      if (name.text === 'select' && ts.isIdentifier(on) && kept.has(named(on))) {
        found.push({ ...kept.get(named(on))!, select: node.arguments[0].getText() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const missing = (one: { filter: string; select: string }) =>
  one.select.includes('*') ? [] : columnsOf(one.filter).filter((c) => !new RegExp(`\\b${c}\\b`).test(one.select));

describe('a write with .or() reads back the columns of its filter', () => {
  it('sees the shapes the code uses', () => {
    const shapes = [
      "db.from('a').update(v).eq('id', 1).or(NOT_REMOVED).select('id').maybeSingle()",
      "whileSame(db.from('a').update(v).or(NOT_REMOVED), asked).select('id')",
      "(g ? write().or(`pending.is.null,pending.neq.${g}`) : write()).select('id')",
      "if (x) write = write.or(NOT_REMOVED); return write.select('id');",
    ];
    for (const s of shapes) expect(orsReadBack(s).map(missing).flat(), s).toHaveLength(1);
    expect(orsReadBack("db.from('a').update(v).or(NOT_REMOVED).select('id, status')").map(missing).flat()).toEqual([]);
    expect(orsReadBack("db.from('a').select('id').or(NOT_REMOVED)")).toEqual([]);
  });

  it('holds everywhere in src', () => {
    const all = files(ROOT).flatMap((path) => {
      const source = readFileSync(path, 'utf8');
      return source.includes('.or(') ? orsReadBack(source).map((o) => ({ ...o, path: path.slice(ROOT.length + 1) })) : [];
    });
    expect(all.length).toBeGreaterThan(12);
    // The row handed back is the changed one, so a filter on a column that the write changes finds nothing and the winner hears that
    // it lost: on 1.1.2027 the academy's "we got it" mail and the staff's alert stopped. A new filter here must be on columns its write leaves as they were.
    const leftAsWas = ['NOT_REMOVED', 'NOT_APPROVED', '`status_secret_hash.is.null,status_secret_hash.eq.${secretHash}`'];
    expect(all.filter((o) => !leftAsWas.includes(o.filter)).map((o) => `${o.path}:${o.line} ${o.filter}`)).toEqual([]);
    expect(all.filter((o) => o.filter === 'NOT_APPROVED').every((o) => o.path === join('app', 'api', 'academy', 'register', 'route.ts'))).toBe(true);
    expect(all.filter((o) => missing(o).length).map((o) => `${o.path}:${o.line} ${o.select} lacks ${missing(o)}`)).toEqual([]);
  });
});
