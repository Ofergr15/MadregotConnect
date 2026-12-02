import { describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, relative } from 'path';
import { NATIVE_API_PATHS } from './fixtures/native-api-paths';

/**
 * Owner rule (2026-12-02, #482): an unapproved account does not use the app. #482 put the gate in requireSession
 * and pinned it for a handful of web paths (pendingCannotAct.test.ts). This pins it for EVERY path the native app
 * calls (fixtures/native-api-paths.ts, derived from the iOS source): a pending runner gets
 * 403 { error: 'pending_approval', code: 'pending' }, except the explicit ALLOWLIST below.
 *
 * "Gets 403" is two facts, both checked per path:
 *   1. the path gate — the real requireSession → requireMember over a mocked DB answers 403 pending for the path;
 *   2. the route — every exported handler of the route file the path resolves to reaches requireSession, directly or
 *      through the helpers it imports (followed file by file off the TypeScript AST). A handler that never asks for
 *      a session never meets the gate, whatever the path says.
 * Paths that fail today are NOT fixed here (changing who can reach a route is the owner's call): they are listed in
 * OPEN_GAPS / BLOCKED_GAPS as expected failures, so closing one makes its `it.fails` fail until the entry is removed.
 * The lists only shrink.
 */

let athleteRows: Array<Record<string, unknown>>;

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { email: 'r@example.com' } }, error: null }) },
  }),
}));

vi.mock('@/lib/maintenance', () => ({
  readMaintenance: async () => null,
  maintenanceBlocks: () => false,
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: table === 'coaches' ? [] : athleteRows, error: null }).then(resolve),
      };
      return chain;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const { requireMember } = await import('@/lib/auth/self-or-staff');

const PENDING = { id: 'p1', name: 'New', role: 'runner', group_id: 'g1', status: 'active', approved: false };

let seq = 0;
function request(path: string): Request {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  return new Request(`https://madregot.app/${path.replace(/:param/g, 'x1')}`, {
    headers: { authorization: `Bearer h.${payload}.sig-${seq++}` },
  });
}

// ─── the lists ────────────────────────────────────────────────────────────────────────────────────────────────

/** Native paths a pending account may still reach: how it learns it is pending, signs in/out, signs up, gets the
 *  "you're in" push, connects its own watch, asks for deletion. #482's APPROVAL_EXEMPT_PREFIXES plus the owner's
 *  02.12 list (device token, sign-out, Garmin connect). */
const ALLOWLIST: readonly string[] = [
  // #482 (APPROVAL_EXEMPT_PREFIXES)
  'api/account/delete-request',
  'api/athletes/update-group',
  'api/auth/apple',
  'api/auth/claim-login',
  'api/auth/email-code',
  'api/auth/email-link/redeem',
  'api/auth/me',
  'api/auth/reviewer',
  'api/join/groups',
  'api/join/phone-link',
  'api/maintenance',
  'api/public/current-plan',
  'api/public/groups',
  'api/public/signup',
  'api/public/signup/status',
  'api/public/stats',
  'api/strava/account-check',
  // owner 02.12: the native device token (push "you're in"), sign-out, and the native Garmin connect routes
  'api/device/register',
  'api/device/revoke',
  'api/me/data-sources/garmin/password',
  'api/me/data-sources/garmin/sso',
  'api/me/data-sources/garmin/ticket',
];

/** Not on the allowlist, and a pending runner still reaches the route today (its handler never asks for a session).
 *  Waiting for owner approval — do not change exposure without it. */
const OPEN_GAPS: Record<string, string> = {
  'api/academy/register': 'GET, POST — academy sign-up form (signed-out by design?)',
  'api/academy/registration': 'GET — is academy registration open',
  'api/academy/workouts': 'GET — the academy workout library, no session',
  'api/admin/mobile-tab-permissions': 'GET — tab permission matrix, no session',
  'api/badges': 'GET — badge catalog, no session',
  'api/config': 'GET — app config, no session',
  'api/events/:param/forecast': 'GET — event weather forecast, no session',
  'api/features/public': 'GET — signed-out flag read (PUBLIC_FEATURE_KEYS)',
  'api/native/auth/refresh': 'POST — native token refresh (device credentials, not a session)',
  'api/native/storage/program-plans/:param/week-:param.pdf': 'GET — redirect to the public program PDF',
  'api/plans/nutrition': 'GET — nutrition plans, no session',
  'api/practice-videos': 'GET — practice videos list, no session',
  'api/program-weeks': 'GET — program weeks, no session',
  'api/reminder-config': 'GET — reminder config, no session',
  'api/store/products': 'GET — store catalog, no session',
  'api/u21/register': 'POST — U21 sign-up form (signed-out by design?)',
};

/** On the allowlist, but the path gate turns a pending runner away today. Waiting for owner approval to open them. */
const BLOCKED_GAPS: Record<string, string> = {
  'api/device/register': 'requireSession refuses pending: /api/device/ is not in APPROVAL_EXEMPT_PREFIXES',
  'api/device/revoke': 'same — sign-out from the native app cannot revoke the device while pending',
  'api/me/data-sources/garmin/password': '#482 exempts /api/garmin/*, not the native /api/me/data-sources/garmin/*',
  'api/me/data-sources/garmin/sso': 'same',
  'api/me/data-sources/garmin/ticket': 'same',
};

/** Native paths with no route on main (a 404, so nothing to gate). Kept exact so the fixture stays honest. */
const UNRESOLVED: readonly string[] = [
  'api/academy',
  'api/account/delete',
  'api/admin/access-groups',
  'api/admin/access-groups/:param',
  'api/admin/access-groups/:param/members',
  'api/admin/access-groups/:param/screens',
  'api/admin/data-check/reconnect',
  'api/admin/surveys/recurring',
  'api/admin/users/:param/screens',
  'api/auth/email-link/redeem',
  'api/chat',
  'api/client-diagnostics',
  'api/client-metrics',
  'api/coach/quiet',
  'api/group-chat/photos',
  'api/race-live/:param/official-results',
  'api/race-live/:param/start',
  'api/workout-shares',
  'api/workout-shares/:param/respond',
];

// ─── static analysis: route file + does each handler reach requireSession ─────────────────────────────────────

const ROOT = join(__dirname, '..', '..');
const API = join(ROOT, 'src', 'app', 'api');

/** Next's own matching, enough for this tree (no route groups, no catch-alls): a literal dir wins, else `[x]`. */
function resolveRoute(path: string): string | null {
  let dir = API;
  for (const seg of path.replace(/^api\//, '').split('/')) {
    const kids = readdirSync(dir).filter((k) => statSync(join(dir, k)).isDirectory());
    const next = (!seg.includes(':param') && kids.includes(seg) ? seg : null) ?? kids.find((k) => /^\[[^.]/.test(k));
    if (!next) return null;
    dir = join(dir, next);
  }
  const file = join(dir, 'route.ts');
  return existsSync(file) ? relative(ROOT, file) : null;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const k of readdirSync(dir)) {
    const p = join(dir, k);
    if (statSync(p).isDirectory()) { if (k !== '__tests__') sourceFiles(p, out); }
    else if (/\.tsx?$/.test(k) && !/\.test\.tsx?$/.test(k)) out.push(p);
  }
  return out;
}

/** `@/x`, `./x`, `../x` → the .ts/.tsx file it names (or its index), else null (a package). */
function resolveModule(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? join(ROOT, 'src', spec.slice(2)) : spec.startsWith('.') ? join(dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

/** One module: its top-level declarations (name → the identifiers each calls or passes as a callback), what it
 *  exports under which local name, and where each imported / re-exported name comes from. */
type Mod = {
  decls: Map<string, Set<string>>;
  exports: Map<string, string>;
  imports: Map<string, { file: string; name: string }>;
  reexports: Map<string, { file: string; name: string }>;
  star: string[];
};

const mods = new Map<string, Mod>();
function modOf(file: string): Mod {
  const hit = mods.get(file);
  if (hit) return hit;
  const m: Mod = { decls: new Map(), exports: new Map(), imports: new Map(), reexports: new Map(), star: [] };
  mods.set(file, m);
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const callsIn = (node: ts.Node): Set<string> => {
    const calls = new Set<string>();
    const visit = (x: ts.Node) => {
      if (ts.isCallExpression(x) || ts.isNewExpression(x)) {
        // Direct calls only: no auth module is imported as a namespace, so `x.y()` never hides a gate.
        if (ts.isIdentifier(x.expression)) calls.add(x.expression.text);
        for (const a of x.arguments ?? []) if (ts.isIdentifier(a)) calls.add(a.text);
      }
      ts.forEachChild(x, visit);
    };
    visit(node);
    return calls;
  };
  const isExported = (n: ts.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((k) => k.kind === ts.SyntaxKind.ExportKeyword);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const src = resolveModule(file, st.moduleSpecifier.text);
      const named = st.importClause?.namedBindings;
      if (src && named && ts.isNamedImports(named)) {
        for (const el of named.elements) m.imports.set(el.name.text, { file: src, name: (el.propertyName ?? el.name).text });
      }
    } else if (ts.isExportDeclaration(st)) {
      const src = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? resolveModule(file, st.moduleSpecifier.text) : null;
      if (!st.exportClause) { if (src) m.star.push(src); continue; }
      if (!ts.isNamedExports(st.exportClause)) continue;
      for (const el of st.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text;
        if (src) m.reexports.set(el.name.text, { file: src, name: local });
        else m.exports.set(el.name.text, local);
      }
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      m.decls.set(st.name.text, callsIn(st));
      if (isExported(st)) m.exports.set(st.name.text, st.name.text);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        const calls = callsIn(d.initializer);
        if (ts.isIdentifier(d.initializer)) calls.add(d.initializer.text); // export const requireStoryAdmin = requireBirthdayAdmin
        m.decls.set(d.name.text, calls);
        if (isExported(st)) m.exports.set(d.name.text, d.name.text);
      }
    }
  }
  return m;
}

const SESSION_FILE = join(ROOT, 'src', 'lib', 'auth-session.ts');
const reaching = new Map<string, boolean>();

/** Does `name`, as seen from `file`, reach requireSession? Followed through imports and re-exports, per file —
 *  so a `gate` in one module never vouches for another module's `gate`. */
function reachesSession(file: string, name: string, stack = new Set<string>()): boolean {
  if (file === SESSION_FILE && name === 'requireSession') return true;
  const key = `${file}#${name}`;
  const known = reaching.get(key);
  if (known !== undefined) return known;
  if (stack.has(key)) return false;
  stack.add(key);
  const m = modOf(file);
  let hit = false;
  const calls = m.decls.get(name);
  if (calls) hit = [...calls].some((c) => (c === name ? false : reachesSession(file, c, stack)));
  else if (m.imports.has(name)) { const i = m.imports.get(name)!; hit = exported(i.file, i.name, stack); }
  stack.delete(key);
  if (stack.size === 0 || hit) reaching.set(key, hit);
  return hit;
}

function exported(file: string, name: string, stack: Set<string>): boolean {
  const m = modOf(file);
  if (m.exports.has(name)) return reachesSession(file, m.exports.get(name)!, stack);
  if (m.reexports.has(name)) { const r = m.reexports.get(name)!; return exported(r.file, r.name, stack); }
  return m.star.some((f) => exported(f, name, stack));
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** The route's exported handlers that never reach requireSession (through its own functions and imports). */
function unsessionedHandlers(file: string): string[] {
  const abs = join(ROOT, file);
  const m = modOf(abs);
  return METHODS.filter((h) => m.exports.has(h) && !reachesSession(abs, m.exports.get(h)!));
}

const routes = new Map(NATIVE_API_PATHS.map((p) => [p as string, resolveRoute(p)]));
const resolved = [...routes].filter(([, f]) => f).map(([p]) => p);
const gatedPaths = resolved.filter((p) => !ALLOWLIST.includes(p));

async function pendingGets403(path: string): Promise<void> {
  athleteRows = [PENDING];
  const denied = await requireMember(request(path));
  expect(denied?.status, `${path}: the path gate`).toBe(403);
  expect(await denied!.json()).toMatchObject({ error: 'pending_approval', code: 'pending' });
  const open = unsessionedHandlers(routes.get(path)!);
  expect(open, `${path} (${routes.get(path)}): handlers that never ask for a session`).toEqual([]);
}

async function pendingPasses(path: string): Promise<void> {
  athleteRows = [PENDING];
  expect(await requireMember(request(path)), `${path}: a pending runner must still reach it`).toBeNull();
}

describe('every native route turns a pending account away (owner rule 2026-12-02)', () => {
  it('the fixture is sorted, unique, and resolves except the known 404s', () => {
    const list = [...NATIVE_API_PATHS] as string[];
    expect(list).toEqual([...new Set(list)].sort());
    expect([...routes].filter(([, f]) => !f).map(([p]) => p)).toEqual([...UNRESOLVED]);
  });

  it('the gap lists name native paths, and an open gap is not allowlisted', () => {
    for (const p of [...Object.keys(OPEN_GAPS), ...Object.keys(BLOCKED_GAPS), ...ALLOWLIST]) {
      expect(NATIVE_API_PATHS as readonly string[], p).toContain(p);
    }
    for (const p of Object.keys(OPEN_GAPS)) expect(ALLOWLIST, p).not.toContain(p);
    for (const p of Object.keys(BLOCKED_GAPS)) expect(ALLOWLIST, p).toContain(p);
  });

  it('the scan follows imports, re-exports and aliases to requireSession (guards the scan itself)', () => {
    const lib = (f: string) => join(ROOT, 'src', 'lib', f);
    expect(exported(lib('auth/self-or-staff.ts'), 'requireMember', new Set())).toBe(true);
    expect(exported(lib('auth/verify.ts'), 'verifyRequest', new Set())).toBe(true);
    expect(exported(lib('birthday-year/access.ts'), 'requireStoryAdmin', new Set())).toBe(true); // const alias
    expect(exported(lib('plan-builder/route-helpers.ts'), 'gate', new Set())).toBe(true);
    // Same name, other module: the share sheet's `gate` is not a session gate.
    expect(exported(lib('share/sheet-model.ts'), 'defaultTemplate', new Set())).toBe(false);
    expect(unsessionedHandlers('src/app/api/feed/route.ts')).toEqual([]);
    expect(unsessionedHandlers('src/app/api/badges/route.ts')).toEqual(['GET']);
  });

  it.each(gatedPaths.filter((p) => !(p in OPEN_GAPS)))('%s → 403 pending_approval', pendingGets403);

  it.each(ALLOWLIST.filter((p) => routes.get(p) && !(p in BLOCKED_GAPS)))('%s → reachable while pending (allowlist)', pendingPasses);

  // Expected failures: waiting for owner approval. When one is closed, its it.fails fails — remove the entry.
  for (const [p, why] of Object.entries(OPEN_GAPS)) it.fails(`KNOWN GAP (open to pending): ${p} — ${why}`, () => pendingGets403(p));
  for (const [p, why] of Object.entries(BLOCKED_GAPS)) it.fails(`KNOWN GAP (allowlisted, blocked): ${p} — ${why}`, () => pendingPasses(p));
});
