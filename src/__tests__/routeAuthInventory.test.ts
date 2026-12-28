import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, relative, sep } from 'path';
import { isGated } from './helpers/routeGates';

/**
 * Holds docs/route-auth-inventory.md and the code together: every route under
 * app/api either gates on a verified identity (Supabase JWT through
 * lib/auth/self-or-staff.ts or a wrapper over it, CRON_SECRET, a device token, a
 * signed URL) or is on the public allowlist below with a reason in the doc.
 *
 * A new route that copy-pastes an unauthenticated body fails here until someone
 * either gates it or decides, in review, that it is public.
 */

const API = fileURLToPath(new URL('../app/api', import.meta.url));
const DOC = fileURLToPath(new URL('../../docs/route-auth-inventory.md', import.meta.url));

// route (relative to app/api) -> kind. Reasons live in the doc.
const PUBLIC_ROUTES = new Map<string, string>([
  ['version', 'public'],
  // Every /api path no other route answers: a fixed 404, nothing is read.
  ['[[...unknown]]', 'public'],
  // Strava calls it unauthenticated; it answers {} before any read and checks subscription_id (#386).
  ['strava/webhook', 'public: Strava webhook'],
  ['ping', 'public'],
  ['health', 'public'],
  ['config', 'public'],
  ['client-log', 'public'],
  ['push/receipt', 'endpoint-as-credential'],
  ['garmin/sso-callback', 'oauth-callback'],
  ['garmin/sso-callback/app', 'oauth-callback'],
  ['public/signup', 'public-form'],
  ['public/signup/status', 'public-form'],
  // The new way in (lib/join-flow, flag native_join_flow): 404 while it is off.
  ['public/join/code', 'public-form'],
  ['public/join/verify', 'login'],
  ['public/join/request', 'public-form'],
  ['public/join/status', 'public-form'],
  ['public/join/correct', 'public-form'],
  ['public/join/password', 'public-form'],
  // A password, then a mailed code (flag signin_password): 404 while it is off, never a session.
  ['auth/password', 'login'],
  ['auth/password/forgot', 'login'],
  ['auth/password/link', 'login'],
  ['public/manifest', 'public'],
  ['public/groups', 'public'],
  ['public/qr', 'public'],
  ['public/current-plan', 'public'],
  ['public/stats', 'public'],
  ['academy/register', 'public-form'],
  ['auth/claim-login', 'login'],
  ['auth/athlete-login', 'login'],
  ['auth/sign-out', 'login'],
  ['auth/claim-member/confirm', 'login'],
  ['features/public', 'public'],
  ['join/groups', 'token-scoped'],
  ['join/phone-link', 'token-scoped'],
  ['release/approved', 'public'],
  ['store/products', 'public'],
  ['dev/auth-log', 'dev-only'],
  ['dev/strava-athletes', 'dev-only'],
  ['device/token', 'device-pairing'],
  ['native/auth/refresh', 'login'],
  ['native/storage/program-plans/[folder]/[file]', 'public'],
  ['events/[id]/forecast', 'public'],
  ['photos/browse/img', 'signed-url'],
  ['photos/browse/video', 'signed-url'],
  ['auth/email-code', 'login'],
  ['auth/apple', 'login'],
  ['auth/reviewer', 'login'],
  ['auth/silent-session', 'login'],
  ['admin/login', 'login'],
  ['u21/register', 'public-form'],
  ['u21/contact', 'public-form'],
  // These five looked gated only because a gate's name sat in a comment or a
  // string. None of them calls a session gate; each guards itself another way.
  ['strava/webhook', 'webhook'],
  ['webhooks/resend', 'webhook-signed'],
  ['sentry/alert-hook', 'webhook-signed'],
  ['strava/callback', 'oauth-callback'],
  ['auth/resolve-role', 'login'],
  ['dev/test-signin', 'dev-only'],
]);

// A route is gated when its CODE calls a gate (requireSession, resolveVerifiedCaller,
// a *Gate() wrapper, …), takes `denied` from one, or reads process.env.CRON_SECRET.
// Read off the TypeScript syntax tree (helpers/routeGates.ts), so a gate's name in a
// comment, a doc block or a string does not count.
const gated = (r: string) => isGated(readFileSync(join(API, r, 'route.ts'), 'utf8'), r);

function routes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return routes(p);
    return e.name === 'route.ts' ? [relative(API, dir).split(sep).join('/')] : [];
  });
}

describe('route auth inventory', () => {
  const all = routes(API);

  it('the gate check recognises a gated route and not a bare one', () => {
    expect(isGated('const { denied, caller } = await resolveVerifiedCaller(request);')).toBe(true);
    expect(isGated('const c = await clubUpdatesCaller(req); if (c.denied) return c.denied;')).toBe(true);
    expect(isGated('const auth = await requireSession(req); if (!auth.ok) return authError(auth);')).toBe(true);
    expect(isGated("if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return no();")).toBe(true);
    expect(isGated("const { email } = await request.json(); db.from('athletes').eq('email', email)")).toBe(false);
  });

  it('a gate named only in a comment or a string does not count', () => {
    const bare = "export async function POST(req: Request) {\n  const { owner_id } = await req.json();\n  return sync(owner_id);\n}\n";
    // Each of these used to pass the old raw-text regex.
    const fakes = [
      '// the token was denied and then acked 200\n' + bare,
      '/** Not requireSession: that 403s a new user. */\n' + bare,
      '// TODO: await resolveVerifiedCaller(req)\n' + bare,
      "const note = 'gated by CRON_SECRET';\n" + bare,
      'const secret = process.env.RESEND_WEBHOOK_SECRET;\n' + bare,
      "const reason = 'denied';\n" + bare,
      'import { requireSession } from "@/lib/auth-session";\n' + bare,
    ];
    expect(fakes.filter((src) => isGated(src))).toEqual([]);
  });

  it('every route is gated or explicitly public', () => {
    const ungated = all.filter((r) => !PUBLIC_ROUTES.has(r) && !gated(r));
    expect(ungated).toEqual([]);
  });

  it('the allowlist has no stale entries', () => {
    const known = new Set(all);
    expect([...PUBLIC_ROUTES.keys()].filter((r) => !known.has(r))).toEqual([]);
  });

  it('every allowlisted route is documented in docs/route-auth-inventory.md', () => {
    const doc = readFileSync(DOC, 'utf8');
    expect([...PUBLIC_ROUTES.keys()].filter((r) => !doc.includes('`/api/' + r + '`'))).toEqual([]);
  });

  it('the doc lists every route, with the right counts, and marks allowlisted ones as such', () => {
    const doc = readFileSync(DOC, 'utf8');
    const table = doc.slice(doc.indexOf('## Every route'));
    const row = (r: string) => table.split('\n').find((l) => l.startsWith('| `/api/' + r + '` |'));
    expect(all.filter((r) => !row(r))).toEqual([]);
    expect(doc).toContain(`(${all.length} routes)`);
    expect(doc).toContain(`${PUBLIC_ROUTES.size} routes are intentionally reachable without a session`);
    // An allowlisted route's row says so, never "verified".
    const wrongKind = [...PUBLIC_ROUTES.keys()].filter((r) => row(r)?.split('|')[4]?.trim() !== 'allowlisted');
    expect(wrongKind).toEqual([]);
  });

  it('no route reads caller identity from a body/query email field without a gate', () => {
    const TRUSTS = /(searchParams\.get\(\s*['"](coach_id|approverEmail|requesterEmail|callerEmail)['"])|body\.(approverEmail|requesterEmail|callerEmail)\b/;
    const offenders = all.filter((r) => {
      const s = readFileSync(join(API, r, 'route.ts'), 'utf8');
      return TRUSTS.test(s) && !isGated(s, r);
    });
    expect(offenders).toEqual([]);
  });
});
