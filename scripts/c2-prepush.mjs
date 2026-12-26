#!/usr/bin/env node
/**
 * Quick check before a push: no type check, no lint, no suite, no network. Needs git and node only.
 * Run by hand; nothing calls it and it installs no hook. A runner should take one test file at a time.
 *
 *   node scripts/c2-prepush.mjs <base> [head]                     the static part, and the list of tests to run
 *   node scripts/c2-prepush.mjs <base> [head] --run <runner.sh>   also runs the first 8 (--max <n>): <runner.sh> <this folder> <test>...
 *
 * Without a head it reads the files on disk. With --run the folder must hold the head.
 * STOP (exit 1): a name imported from a file that does not export it, an object or props without a field the type asks
 * for, a new explicit `any`. MOCK: a hand-written mock
 * lacks a name the code now takes from that file; red only if the test gets there, so that test is in the list. RISK:
 * a guess about the types of a changed test. Neither of the two stops.
 * Tests: the ones that import, mock or read a touched file, then the guards that scan a folder a touched file is in.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const args = process.argv.slice(2);
const at = args.indexOf('--run');
const runner = at >= 0 ? args.splice(at, 2)[1] : null;
const cap = args.indexOf('--max');
const max = cap >= 0 ? Number(args.splice(cap, 2)[1]) : 8;
const [base, head] = args;
if (!base || !(max > 0) || (at >= 0 && !runner)) { console.error('Usage: node scripts/c2-prepush.mjs <base> [head] [--run <runner.sh>]'); process.exit(2); }
const git = (argv, input) => {
  const r = spawnSync('git', argv, { input, maxBuffer: 1 << 30 });
  if (r.status !== 0) { console.error(String(r.stderr)); process.exit(2); }
  return r.stdout;
};
const lines = (b) => String(b).split('\n').filter(Boolean);
const started = Date.now();

// ---- the tree at the head
const CODE = /\.(tsx?|mts|mjs)$/;
const TEST = /\.test\.tsx?$/;
const files = new Map();
const readAt = (sha, names, into) => { // one git process for all; a file that is not there is left out
  const out = git(['cat-file', '--batch'], names.map((f) => `${sha}:${f}\n`).join(''));
  let i = 0;
  for (const f of names) {
    const nl = out.indexOf(10, i);
    const line = out.toString('utf8', i, nl);
    if (line.endsWith(' missing')) { i = nl + 1; continue; }
    const size = Number(line.split(' ').pop());
    into.set(f, out.toString('utf8', nl + 1, nl + 1 + size));
    i = nl + size + 2;
  }
  return into;
};
if (head) {
  readAt(head, lines(git(['ls-tree', '-r', '--name-only', head, 'src', 'scripts'])).filter((f) => CODE.test(f) || f.endsWith('.json')), files);
} else {
  for (const f of lines(git(['ls-files', '-co', '--exclude-standard', 'src', 'scripts']))) {
    if ((CODE.test(f) || f.endsWith('.json')) && existsSync(f)) files.set(f, readFileSync(f, 'utf8'));
  }
}
const touched = new Set(lines(git(['diff', '--name-only', '--no-renames', base, ...(head ? [head] : [])])));
if (!head) for (const f of lines(git(['ls-files', '-o', '--exclude-standard']))) touched.add(f);

// ---- imports
const resolve = (from, spec) => {
  const p = spec.startsWith('@/') ? `src/${spec.slice(2)}` : spec.startsWith('.') ? path.posix.join(path.posix.dirname(from), spec) : null;
  if (!p) return null;
  const all = [p, `${p}.ts`, `${p}.tsx`, `${p}.mts`, `${p}.mjs`, `${p}/index.ts`, `${p}/index.tsx`];
  // A file this change deleted is not in the tree any more; whoever still imports it is worth running.
  return all.find((c) => files.has(c)) ?? all.find((c) => touched.has(c)) ?? null;
};
// Comments out, strings kept: a `/*` inside a string is not a comment.
const STRINGS_AND_COMMENTS = /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/.*$/gm;
const stripped = new Map();
const code = (s) => { if (!stripped.has(s)) stripped.set(s, s.replace(STRINGS_AND_COMMENTS, (_, str) => str ?? '')); return stripped.get(s); };
const SPEC = /(?:\bfrom|\bimport|\bimport\(|\brequire\(|\bvi\.(?:mock|doMock|importActual|importOriginal)(?:<[^>]*(?:\([^)]*\))?[^>]*>)?\()\s*(?:import\()?['"]([^'"\n]+)['"]/g;
const NAMED = /\b(import|export)\s+(type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
const deps = new Map();
for (const [f, s] of files) {
  if (!CODE.test(f)) continue;
  const to = new Set();
  for (const m of code(s).matchAll(SPEC)) { const r = resolve(f, m[1]); if (r) to.add(r); }
  deps.set(f, to);
}
const usersOf = new Map();
for (const [f, to] of deps) for (const t of to) usersOf.set(t, [...(usersOf.get(t) ?? []), f]);
const namedOf = (f) => [...code(files.get(f) ?? '').matchAll(NAMED)].map((m) => ({
  to: resolve(f, m[4]),
  spec: m[4],
  names: m[3].split(',').map((n) => n.trim()).filter(Boolean).map((n) => ({ type: !!m[2] || n.startsWith('type '), name: n.replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim() })),
}));

const close = new Map(); // test -> how close (0 = itself, 1 = imports, mocks or reads the file, 2 = through one file)
const put = (t, n) => { if ((close.get(t) ?? 9) > n) close.set(t, n); };
const stop = [];
const risk = [];
const mocks = [];

// ---- 1. a name that is not exported (null = the file re-exports everything of another, so it is not judged)
const exportsOf = (f) => {
  const s = code(files.get(f) ?? '');
  if (/export\s*\*/.test(s) || !CODE.test(f)) return null;
  const out = new Set(/export\s+default\b/.test(s) ? ['default'] : []);
  for (const m of s.matchAll(/export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const\s+enum|const|let|var|class|interface|type|enum)\s+([\w$]+)/g)) out.add(m[1]);
  for (const m of s.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) for (const n of m[1].split(',')) { const w = n.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()?.trim(); if (w) out.add(w); }
  for (const m of s.matchAll(/export\s+const\s+[{[]([^=]*)[}\]]\s*(?::[^=]*)?=/g)) for (const n of m[1].split(',')) { const w = n.split(':').pop()?.trim(); if (w) out.add(w); }
  return out;
};
const touchedCode = [...touched].filter((f) => files.has(f) && CODE.test(f));
const importers = new Set([...touchedCode, ...[...touched].flatMap((f) => usersOf.get(f) ?? [])]);
const exported = new Map();
for (const f of importers) for (const { to, spec, names } of namedOf(f)) {
  if (!to && touched.has(f) && !TEST.test(f) && spec.startsWith('@/')) stop.push(`${f}: imports ${spec}, which is not there`);
  if (!to || !(touched.has(f) || touched.has(to))) continue;
  if (!files.has(to)) { if (/^(src|scripts)\//.test(to)) stop.push(`${f}: imports ${to}, which is gone`); continue; }
  if (!exported.has(to)) exported.set(to, exportsOf(to));
  const have = exported.get(to);
  if (have) for (const n of names) if (!have.has(n.name)) stop.push(`${f}: ${n.name} is not exported by ${to}`);
}

// ---- 2. a mock written by hand that lacks a name a touched file takes from the mocked one
const near = (test, target, depth = 3) => { // does the test reach the file? through at most three imports
  let edge = new Set([test]);
  for (let i = 0; i < depth; i++) { edge = new Set([...edge].flatMap((f) => [...(deps.get(f) ?? [])])); if (edge.has(target)) return true; }
  return false;
};
const needs = new Map(); // mocked file -> name -> touched files that take it now and did not before
const old = readAt(base, touchedCode.filter((x) => !TEST.test(x)), new Map());
for (const f of touchedCode.filter((x) => !TEST.test(x))) {
  const before = code(old.get(f) ?? '');
  const had = new Set([...before.matchAll(NAMED)].flatMap((m) => m[3].split(',').map((n) => `${resolve(f, m[4])} ${n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim()}`)));
  for (const { to, names } of namedOf(f)) if (to) for (const n of names) if (!n.type && !had.has(`${to} ${n.name}`)) {
    if (!needs.has(to)) needs.set(to, new Map());
    needs.get(to).set(n.name, [...(needs.get(to).get(n.name) ?? []), f]);
  }
}
const isType = (f, name) => new RegExp(`export\\s+(?:declare\\s+)?(?:interface|type)\\s+${name.replace(/\$/g, '\\$')}\\b`).test(files.get(f) ?? '');
const factoryAt = (s, from) => { // the text of the call, up to its closing bracket
  let n = 0;
  for (let i = from; i < s.length; i++) { if (s[i] === '(') n++; else if (s[i] === ')' && --n === 0) return s.slice(from, i + 1); }
  return s.slice(from);
};
const MOCK = /\bvi\.(?:mock|doMock)(?:<[^(]*>)?\(\s*(?:import\()?['"]([^'"]+)['"]\)?\s*,/g;
for (const [f, s] of files) {
  if (!TEST.test(f) || !s.includes('vi.')) continue;
  for (const m of s.matchAll(MOCK)) {
    const to = resolve(f, m[1]);
    const want = to && needs.get(to);
    if (!want) continue;
    const text = factoryAt(s, m.index + m[0].indexOf('('));
    // The real file spread in, or a factory made elsewhere: nothing to say.
    if (/importOriginal|importActual|\.\.\.|=>\s*[\w$.]+\s*(\(|\)$)|new Proxy/.test(text)) continue;
    for (const [name, by] of want) {
      if (new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}([^\\w$]|$)`).test(text) || isType(to, name)) continue;
      const via = by.find((b) => near(f, b));
      if (via) { put(f, 1); mocks.push(`${f}: its mock of ${to} has no ${name}, which ${via} now takes from it`); }
    }
  }
}

// ---- 3. explicit any (the same count as noAnyRatchet and noAnyApiRatchet)
const ANY = /(?::\s*any\b|\bas\s+any\b|<any\b|\bany\[\]|,\s*any\s*[>,)]|\bRecord<string,\s*any>)/g;
const countAny = (s) => (s.replace(/catch\s*\(\s*\w+\s*:\s*any\s*\)/g, '').match(ANY) ?? []).length;
const json = (f) => (files.has(f) ? JSON.parse(files.get(f)) : {});
const allowed = { ...json('src/__tests__/fixtures/no-any-baseline.json'), ...json('src/__tests__/noAnyApiRatchet.baseline.json') };
for (const f of touchedCode.filter((x) => /^src\/.*\.tsx?$/.test(x) && !TEST.test(x) && !x.startsWith('src/__tests__/'))) {
  const n = countAny(files.get(f));
  if (n > (allowed[f] ?? 0)) stop.push(`${f}: ${n} explicit any, ${allowed[f] ?? 0} allowed`);
}

// ---- 4. an object or a component's props without a field its type asks for (the typescript parser only, no type check)
let ts = null;
try { ts = createRequire(path.join(process.cwd(), 'package.json'))('typescript'); } catch { console.log('No typescript in node_modules: missing fields are not looked for'); }
if (ts) {
  const trees = new Map();
  const tree = (f) => { if (!trees.has(f)) trees.set(f, ts.createSourceFile(f, files.get(f), 99, true)); return trees.get(f); };
  const importsOf = (f) => { // local name -> [file, name there]
    const out = new Map();
    const bind = (to, el) => { if (ts.isIdentifier(el.name)) out.set(el.name.text, [to, (el.propertyName ?? el.name).text]); };
    (function walk(n) {
      if (ts.isImportDeclaration(n) && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings)) {
        const to = resolve(f, n.moduleSpecifier.text); if (to) n.importClause.namedBindings.elements.forEach((e) => bind(to, e));
      } else if (ts.isVariableDeclaration(n) && n.initializer && ts.isAwaitExpression(n.initializer) && ts.isObjectBindingPattern(n.name)) {
        const c = n.initializer.expression;
        const to = ts.isCallExpression(c) && c.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(c.arguments[0]) ? resolve(f, c.arguments[0].text) : null;
        if (to) n.name.elements.forEach((e) => bind(to, e));
      }
      ts.forEachChild(n, walk);
    })(tree(f));
    return out;
  };
  const named = (f, name, kind) => tree(f).statements.filter((n) => kind(n) && n.name?.text === name);
  const required = (f, t, depth = 0) => { // the fields a type asks for; null = not known, so nothing is said
    if (!t || depth > 4) return null;
    if (ts.isTypeLiteralNode(t) || ts.isInterfaceDeclaration(t)) {
      const own = t.members.filter((m) => m.name && !m.questionToken && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))).map((m) => m.name.text);
      const up = (t.heritageClauses ?? []).flatMap((h) => h.types).flatMap((x) => (x.typeArguments || !ts.isIdentifier(x.expression) ? [] : required(f, { ref: x.expression.text }, depth + 1) ?? []));
      return [...own, ...up];
    }
    if (t.kind !== undefined && ts.isIntersectionTypeNode(t)) return t.types.flatMap((x) => required(f, x, depth + 1) ?? []);
    const name = t.ref ?? (ts.isTypeReferenceNode(t) && !t.typeArguments && ts.isIdentifier(t.typeName) ? t.typeName.text : null);
    if (!name || !files.has(f)) return null;
    const here = named(f, name, (n) => ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n));
    if (here.length === 1) return here[0].typeParameters ? null : required(f, ts.isInterfaceDeclaration(here[0]) ? here[0] : here[0].type, depth + 1);
    const from = here.length ? null : importsOf(f).get(name);
    return from ? required(from[0], { ref: from[1] }, depth + 1) : null;
  };
  const params = new Map(); // "file name" -> for each parameter the fields it asks for
  const asks = (f, name) => {
    const key = `${f} ${name}`;
    if (!params.has(key)) {
      const fns = named(f, name, ts.isFunctionDeclaration);
      let fn = fns.length === 1 ? fns[0] : null;
      if (!fns.length) for (const st of tree(f).statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
        if (d.name.text === name && !d.type && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) fn = d.initializer;
      }
      params.set(key, fn && !fn.typeParameters ? fn.parameters.map((p) => required(f, p.type)) : []);
    }
    return params.get(key);
  };
  const keys = (list) => (list.some((p) => ts.isSpreadAssignment(p) || ts.isJsxSpreadAttribute(p) || (p.name && ts.isComputedPropertyName(p.name))) ? null : new Set(list.map((p) => p.name.text)));
  for (const f of importers) {
    if (!/\.tsx?$/.test(f) || !files.has(f)) continue;
    const from = importsOf(f);
    const miss = (n, name, i, have) => {
      const [to, there] = from.get(name) ?? [];
      if (!to || !have || !/\.tsx?$/.test(to) || !files.has(to) || !(touched.has(f) || touched.has(to))) return;
      const lost = (asks(to, there)[i] ?? []).filter((k) => !have.has(k));
      if (lost.length) stop.push(`${f}:${tree(f).getLineAndCharacterOfPosition(n.getStart()).line + 1} ${name} is given no ${[...new Set(lost)].join(', ')}, which its type asks for`);
    };
    (function walk(n) {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) n.arguments.forEach((a, i) => { if (ts.isObjectLiteralExpression(a)) miss(n, n.expression.text, i, keys(a.properties)); });
      else if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && ts.isIdentifier(n.tagName)) miss(n, n.tagName.text, 0, keys(n.attributes.properties)?.add('children') ?? null);
      ts.forEachChild(n, walk);
    })(tree(f));
  }
}

// ---- 5. changed tests that run but may not pass the type check
const RISKS = [
  [/\.mock\.calls(?:\[\d+\]|\.at\(-?\d+\))!?\[\d+\]/, 'reads an argument of a mock call: vi.fn() without parameters has none in its type'],
  [/\}\s*\)?\s+as\s+(?!const\b|unknown\b|never\b|any\b|typeof\b|Record<)[A-Z]\w*/, 'an object cast to a type: a missing field is an error here unless it goes through unknown'],
  [/(?:const|let)\s+[\w$]+\s*=\s*(?:async\s*)?\((?:[\w$]+)(?:\s*,\s*[\w$]+)*\)\s*=>/, 'a function whose parameters have no type'],
  [/\bfunction\s+[\w$]+\((?:[\w$]+)(?:\s*,\s*[\w$]+)*\)/, 'a function whose parameters have no type'],
  [/process\.env\.NODE_ENV\s*=[^=]/, 'NODE_ENV is read only in the types: use vi.stubEnv'],
  [/@ts-expect-error/, 'an error when the line below has none'],
];
const added = new Map();
let cur = null; let no = 0;
for (const l of String(git(['diff', '-U0', '--no-renames', base, ...(head ? [head] : []), '--', 'src'])).split('\n')) {
  if (l.startsWith('+++ ')) { cur = l.slice(6); added.set(cur, []); } else if (l.startsWith('@@')) no = Number(l.match(/\+(\d+)/)?.[1]); else if (l.startsWith('+')) added.get(cur)?.push([no++, l.slice(1)]);
}
for (const f of touched) if (files.has(f) && !added.has(f)) added.set(f, files.get(f).split('\n').map((l, i) => [i + 1, l]));
for (const [f, ls] of added) if (/^src\/__tests__\/.*\.tsx?$/.test(f) || TEST.test(f)) for (const [n, l] of ls) {
  const hit = RISKS.find(([re]) => re.test(l));
  if (hit) risk.push(`${f}:${n} ${hit[1]}`);
}

// ---- 6. the tests to run
const tests = [...files.keys()].filter((f) => TEST.test(f));
for (const f of touched) {
  if (TEST.test(f) && files.has(f)) put(f, 0);
  for (const u of usersOf.get(f) ?? []) {
    if (TEST.test(u)) put(u, 1);
    else if (!touched.has(u)) for (const v of usersOf.get(u) ?? []) if (TEST.test(v)) put(v, 2);
  }
}
const paths = [...touched].filter((f) => !TEST.test(f));
for (const t of tests) if (paths.some((f) => files.get(t).includes(f) || (f.startsWith('src/') && files.get(t).includes(`'${f.slice(4)}'`)))) put(t, 1);

// A guard lists a folder (itself or through a script it imports). It is run when a touched file is in one of its folders.
const LISTS = /readdirSync|globSync|git ls-files|git grep|import\.meta\.glob/;
const AREA = /['"`]((?:src|supabase|ios|messages|docs|scripts|public)(?:\/[\w()[\]./-]*)?)['"`]((?:\s*,\s*['"][\w()[\].-]+['"])*)/g;
const areas = (s) => [...s.matchAll(AREA)].map((m) => [m[1], ...[...m[2].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])].join('/').replace(/\/+$/, ''));
const guards = tests.filter((t) => {
  const own = [t, ...[...(deps.get(t) ?? [])].filter((d) => d.startsWith('scripts/') || d.startsWith('src/__tests__/'))].map((f) => code(files.get(f) ?? ''));
  if (!own.some((s) => LISTS.test(s))) return false;
  const a = own.flatMap(areas).filter((x) => !CODE.test(x));
  return !a.length || [...touched].some((f) => a.some((x) => f === x || f.startsWith(`${x}/`)));
});
const first = [...close].filter(([t, n]) => n < 2 && !guards.includes(t)).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([t]) => t);
const later = [...close].filter(([t, n]) => n === 2 && !guards.includes(t)).map(([t]) => t).sort();

// ---- the answer
console.log(`${touched.size} files touched, ${tests.length} tests read, ${((Date.now() - started) / 1000).toFixed(1)} s`);
for (const s of new Set(stop)) console.log(`STOP  ${s}`);
for (const s of new Set(mocks)) console.log(`MOCK  ${s}`);
for (const s of new Set(risk)) console.log(`RISK  ${s}`);
console.log(`\nCLOSEST ${first.length}`); for (const t of first) console.log(t);
console.log(`\nGUARDS ${guards.length}`); for (const t of guards) console.log(t);
console.log(`\nFURTHER ${later.length} (through one more file; listed, not run)`); for (const t of later) console.log(t);
let red = stop.length > 0;
if (runner) {
  console.log('\nRUN');
  // Changed tests, the closest ones and the guards in turn, so a short run holds some of each. The two guards of
  // explicit any come last: part 3 above is the same count.
  const same = guards.filter((t) => /noAny(Api)?Ratchet/.test(t));
  const turn = [first.filter((t) => !touched.has(t)), guards.filter((t) => !same.includes(t))];
  const rest = Array.from({ length: Math.max(...turn.map((t) => t.length)) }, (_, i) => turn.map((t) => t[i])).flat().filter(Boolean);
  const all = [...first.filter((t) => touched.has(t)), ...rest, ...same];
  console.log(`${Math.min(max, all.length)} of ${all.length}`);
  const r = spawnSync('bash', [runner, process.cwd(), ...all.slice(0, max)], { stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 });
  const out = String(r.stdout); console.log(out);
  // The runner may answer 0 with a red file inside, so its lines are read too.
  red ||= r.status !== 0 || /\brc=[1-9]|^MISSING|^STOP/m.test(out);
}
console.log(red ? 'RED' : runner ? 'GREEN' : 'STATIC GREEN');
process.exit(red ? 1 : 0);
