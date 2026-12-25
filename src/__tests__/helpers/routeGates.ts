import ts from 'typescript';

/**
 * Finds the auth gates a route really runs, by walking its syntax tree.
 *
 * The route-gate invariant tests used to match a regex against the raw file,
 * so a route passed if a gate's name appeared anywhere: in a comment ("was
 * denied and then acked 200"), in a doc block ("Not requireSession: …"), or
 * inside a longer env name (RESEND_WEBHOOK_SECRET). Comments and string text
 * never become nodes here, and only these code shapes count:
 *
 *  - a call whose callee is a gate function (`requireSession(req)`,
 *    `auth.resolveVerifiedCaller(req)`, `tagsGate(req)`, `authError(auth)`);
 *  - `denied` taken from a call's result, destructured
 *    (`const { denied } = await staff(req)`) or read off it
 *    (`const c = await clubUpdatesCaller(req); if (c.denied) …`). That is how
 *    every domain wrapper over lib/auth/self-or-staff.ts hands back its refusal;
 *  - a read of `process.env.CRON_SECRET` (the cron bearer check), or a call to
 *    `cronAuthDenied(request)` (lib/cron/auth.ts, the shared fail-closed check).
 */

/** Callee names that resolve identity server-side. */
export const GATE_CALL = /^(requireDevice\w*|requireAthlete\w*|requireSession|requireCallerForAthlete|requireMember|requireStaff|requireStaffCaller|requirePackLeader|resolveVerifiedCaller|verifyRequest|loadPain\w*|\w*Gate|authError|cronAuthDenied|isAuthorizedCron)$/;

const ENV_GATES = new Set(['CRON_SECRET']);

export interface RouteGates {
  /** Names of gate functions the code calls (callee identifier or property name). */
  calls: Set<string>;
  /** `denied` destructured from, or read off, a call's result. */
  deniedBinding: boolean;
  /** `process.env.<NAME>` reads of a gate secret. */
  env: Set<string>;
}

function calleeName(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isParenthesizedExpression(expr)) return calleeName(expr.expression);
  return null;
}

function isProcessEnv(expr: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(expr)
    && expr.name.text === 'env'
    && ts.isIdentifier(expr.expression)
    && expr.expression.text === 'process';
}

function hasCall(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) return true;
  return ts.forEachChild(node, (c) => (hasCall(c) ? true : undefined)) ?? false;
}

function bindsDenied(name: ts.BindingName): boolean {
  if (ts.isIdentifier(name)) return false;
  return name.elements.some((el) => {
    if (ts.isOmittedExpression(el)) return false;
    if (ts.isIdentifier(el.name)) {
      const key = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
      return key === 'denied' || el.name.text === 'denied';
    }
    return bindsDenied(el.name);
  });
}

export function routeGates(source: string, fileName = 'route.ts'): RouteGates {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: RouteGates = { calls: new Set(), deniedBinding: false, env: new Set() };
  // Variables holding a call's result, for `c.denied`.
  const fromCall = new Set<string>();
  const deniedReads: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (name && GATE_CALL.test(name)) out.calls.add(name);
    } else if (ts.isVariableDeclaration(node)) {
      if (node.initializer && hasCall(node.initializer)) {
        if (bindsDenied(node.name)) out.deniedBinding = true;
        if (ts.isIdentifier(node.name)) fromCall.add(node.name.text);
      }
    } else if (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression)) {
      if (ENV_GATES.has(node.name.text)) out.env.add(node.name.text);
    } else if (ts.isPropertyAccessExpression(node) && node.name.text === 'denied' && ts.isIdentifier(node.expression)) {
      deniedReads.push(node.expression.text);
    } else if (ts.isElementAccessExpression(node) && isProcessEnv(node.expression)) {
      const arg = node.argumentExpression;
      if (ts.isStringLiteralLike(arg) && ENV_GATES.has(arg.text)) out.env.add(arg.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (deniedReads.some((v) => fromCall.has(v))) out.deniedBinding = true;
  return out;
}

/** True when the route's code (not its comments or strings) runs a gate. */
export function isGated(source: string, fileName?: string): boolean {
  const g = routeGates(source, fileName);
  return g.calls.size > 0 || g.deniedBinding || g.env.size > 0;
}

/** Callee names of every `await f(...)` / `await x.f(...)` in the code, one entry per call. */
export function awaitedCalls(source: string, fileName = 'route.ts'): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isAwaitExpression(node) && ts.isCallExpression(node.expression)) {
      const name = calleeName(node.expression.expression);
      if (name) out.push(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** HTTP handlers the route exports (`export async function GET`, `export const POST = …`). */
export function exportedHandlers(source: string, fileName = 'route.ts'): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
  const exported = (n: ts.Node) =>
    ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const out: string[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && exported(st) && METHOD.test(st.name.text)) out.push(st.name.text);
    if (ts.isVariableStatement(st) && exported(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && METHOD.test(d.name.text)) out.push(d.name.text);
      }
    }
  }
  return out;
}
