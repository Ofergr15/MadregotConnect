import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { join } from 'path';
import { canApprove, isSuperUser, SUPER_USER_EMAIL } from '@/lib/constants';
import { routeGates } from './helpers/routeGates';

/**
 * These routes used to take the caller's identity from `x-user-email` — a header
 * the caller writes themselves. Sending a coach's address was enough to read any
 * athlete's PRs, badges, volume, GPS traces and Garmin data, and to be handed
 * `role: 'admin'` by /api/auth/me. They now resolve identity from the Supabase
 * session instead.
 *
 * Two kinds of test here, because the interesting failure is a silent
 * regression: a source-level guard that the header can't creep back into these
 * files, and behavioural tests for the two routes whose contract actually
 * changed shape (auth/me and activities).
 */

const SRC = new URL('../', import.meta.url);

const MIGRATED_ROUTES = [
  'app/api/athletes/prs/route.ts',
  'app/api/athletes/heatmap/route.ts',
  'app/api/athletes/volume-history/route.ts',
  'app/api/athletes/badges/route.ts',
  'app/api/athletes/summary/route.ts',
  'app/api/challenges/route.ts',
  'app/api/activities/route.ts',
  'app/api/activities/details/route.ts',
  'app/api/garmin/activity-details/route.ts',
  'app/api/auth/me/route.ts',
  // 2026-11-21: was unauthenticated and returned a plan-accuracy % on a named person's run.
  'app/api/activities/[id]/plan-match/route.ts',
  // 2026-11-23: a pace history on a named person — self-or-staff.
  'app/api/activities/similar/route.ts',
  // 2026-11-24 (b23): pack leaders, pack chat digest, own races + race plans.
  'app/api/packs/mine/route.ts',
  'app/api/packs/[id]/home/route.ts',
  'app/api/packs/[id]/moments/[mid]/send/route.ts',
  'app/api/packs/[id]/attendance/route.ts',
  'app/api/packs/[id]/attendance/history/route.ts',
  'app/api/packs/[id]/week-summary/route.ts',
  'app/api/academy/my-races/route.ts',
  'app/api/academy/race-plan/route.ts',
  // 2026-12-18 (Q-210): club v2 — member-gated; pain reporter names staff-only.
  'app/api/club/summary/route.ts',
  'app/api/club/numbers/route.ts',
];

// Most of these files still discuss the old header in a comment explaining what
// changed, so the guard has to match the READ, not the string.
const READS_EMAIL_HEADER = /headers\s*\.\s*get\(\s*['"]x-user-email['"]/;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name === 'route.ts' ? [path] : [];
  });
}

describe('verified identity on every API route', () => {
  // Proves the guard below can actually fail — it's asserting the ABSENCE of a
  // pattern, which a typo'd regex would satisfy for every file forever.
  it('recognises the header read it is guarding against', () => {
    expect(`const email = (request.headers.get('x-user-email') || '').toLowerCase();`)
      .toMatch(READS_EMAIL_HEADER);
    expect(`const email = request.headers.get("x-user-email");`).toMatch(READS_EMAIL_HEADER);
    // ...and isn't just matching the words wherever they appear.
    expect(`// identity used to come from x-user-email`).not.toMatch(READS_EMAIL_HEADER);
  });

  // Not just the ten routes this change touched: with those migrated, NO route
  // takes identity from the header any more, so the whole directory is the
  // invariant worth holding. A new route copy-pasting the old block fails here.
  it('no route resolves the caller from a client-supplied header', () => {
    const root = fileURLToPath(new URL('app/api', SRC));
    const offenders = routeFiles(root).filter((f) => READS_EMAIL_HEADER.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  // Every gate in lib/auth/self-or-staff.ts qualifies — they all funnel through
  // `resolveVerifiedCaller`, and which one a route picks is a scope decision
  // (self-or-staff vs. any club member vs. staff-only), not an identity one.
  // A real call, read off the syntax tree: these files explain the old header
  // in comments, and a comment naming a gate is not a gate.
  const SESSION_GATE = /^(resolveVerifiedCaller|requireCallerForAthlete|requireSession|requireMember|requireStaff|requireStaffCaller|requirePackLeader)$/;
  it.each(MIGRATED_ROUTES)('%s gates on a verified session', (route) => {
    const { calls } = routeGates(readFileSync(new URL(route, SRC), 'utf8'), route);
    expect([...calls].filter((c) => SESSION_GATE.test(c)), route).not.toEqual([]);
  });

  // The client half: sending the header is what made forging it the obvious
  // attack, and a route that starts reading it again would find it there.
  it('the shared client helpers no longer send the header', () => {
    expect(readFileSync(new URL('lib/api.ts', SRC), 'utf8')).not.toMatch(/['"]x-user-email['"]\s*:/);
  });
});

// `x-coach-email` is the same trap as `x-user-email` with a staff-sounding name:
// the client writes it, so trusting it would hand coach powers to anybody who
// types a coach's address into a header. No route reads it today; this holds
// that line for every file under app/api (routes and their helper modules) plus
// the request proxy, which sees every request before a route does.
//
// Header names are case-insensitive on the wire, so the guard is too. It covers
// the accessor forms a route would plausibly use:
//   request.headers.get('x-coach-email')      (await headers()).get("X-Coach-Email")
//   req.headers?.get(`x-coach-email`)         headers['x-coach-email']
//   headers.has('x-coach-email')              req.headers[ "X-COACH-EMAIL" ]
const READS_COACH_EMAIL_HEADER =
  /(?:\.\s*(?:get|has|getAll)\s*\(\s*|\[\s*)[`'"]x-coach-email[`'"]/i;

// Belt and braces: the header name as a string literal anywhere in code, which
// also catches `const H = 'x-coach-email'; headers.get(H)` and destructuring.
// Comments are stripped first so a note explaining the ban can't trip it.
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const NAMES_COACH_EMAIL_HEADER = /[`'"]x-coach-email[`'"]/i;

// Files that read the header TODAY and are knowingly tolerated, as
// 'path relative to src:line'. Empty on purpose — as of 2026-12-19 no route
// reads it. Anything added here is a possible auth/privacy bug, not a fix:
// raise it with the owner rather than growing this list quietly.
const COACH_EMAIL_HEADER_ALLOWLIST: string[] = [];

function serverFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return serverFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('no API route trusts x-coach-email', () => {
  const srcRoot = fileURLToPath(SRC);
  const files = [
    ...serverFiles(fileURLToPath(new URL('app/api', SRC))),
    fileURLToPath(new URL('proxy.ts', SRC)),
  ];
  const offenders = (re: RegExp) =>
    files.flatMap((f) =>
      stripComments(readFileSync(f, 'utf8'))
        .split('\n')
        .flatMap((line, i) => (re.test(line) ? [`${f.slice(srcRoot.length)}:${i + 1}`] : [])),
    );

  // As above: an absence check is only worth something if the pattern can hit.
  it('recognises every header-access form it is guarding against', () => {
    for (const read of [
      `const coach = request.headers.get('x-coach-email');`,
      `const coach = req.headers.get("X-Coach-Email");`,
      'const coach = req.headers?.get(`x-coach-email`);',
      `const coach = (await headers()).get('x-coach-email');`,
      `const coach = headers()['x-coach-email'];`,
      `const coach = req.headers[ "X-COACH-EMAIL" ];`,
      `if (request.headers.has('x-coach-email')) {}`,
    ]) {
      expect(read).toMatch(READS_COACH_EMAIL_HEADER);
      expect(stripComments(read)).toMatch(NAMES_COACH_EMAIL_HEADER);
    }
    expect(`const H = 'x-coach-email'; request.headers.get(H);`).toMatch(NAMES_COACH_EMAIL_HEADER);
    // ...and not the words in prose, or other headers that merely start alike.
    expect(stripComments(`// never trust x-coach-email`)).not.toMatch(NAMES_COACH_EMAIL_HEADER);
    expect(stripComments(`/* 'x-coach-email' was dropped */`)).not.toMatch(NAMES_COACH_EMAIL_HEADER);
    expect(`request.headers.get('x-coach-email-hint')`).not.toMatch(READS_COACH_EMAIL_HEADER);
    expect(`request.headers.get('x-user-email')`).not.toMatch(READS_COACH_EMAIL_HEADER);
  });

  it('scans a real set of files, including the proxy', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((f) => f.endsWith('proxy.ts'))).toBe(true);
  });

  it('no route reads the header in any accessor form', () => {
    expect(offenders(READS_COACH_EMAIL_HEADER).filter((o) => !COACH_EMAIL_HEADER_ALLOWLIST.includes(o)))
      .toEqual([]);
  });

  it('no route even names the header in code', () => {
    expect(offenders(NAMES_COACH_EMAIL_HEADER).filter((o) => !COACH_EMAIL_HEADER_ALLOWLIST.includes(o)))
      .toEqual([]);
  });

  // A stale entry would let the header come back on that line unnoticed.
  it('the allowlist holds only lines that still read the header', () => {
    const live = offenders(NAMES_COACH_EMAIL_HEADER);
    expect(COACH_EMAIL_HEADER_ALLOWLIST.filter((e) => !live.includes(e))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

// Maintenance mode is off for everything below. resolveVerifiedCaller reads it on
// every request, and that read is a real `app_settings` query — it would show up in
// `ops` and make "no query ran before the 403" look false. Which gate wins during a
// window is pinned in maintenanceEnforcement.test.ts instead.
vi.mock('@/lib/maintenance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/maintenance')>()),
  readMaintenance: async () => ({ on: false, allow: [] }),
}));

const requireSession = vi.fn();
vi.mock('@/lib/auth-session', () => ({
  requireSession: (req: Request) => requireSession(req),
  authError: (result: { status: number; error: string }) =>
    new Response(JSON.stringify({ error: result.error }), { status: result.status }),
}));

const ME = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

type SessionOverrides = Partial<{
  email: string;
  athleteId: string | null;
  role: string;
  athleteStatus: string | null;
  isStaff: boolean;
  isSuperUser: boolean;
  canApprove: boolean;
}>;

const session = (over: SessionOverrides = {}) => {
  const email = over.email ?? 'runner@madregot.local';
  return {
    ok: true as const,
    user: {
      email,
      athleteId: ME,
      name: 'Runner',
      role: 'runner',
      groupId: null,
      athleteStatus: 'active',
      isStaff: false,
      // requireSession resolves these as `athletes` row flag OR email literal
      // (migration 084). It's mocked here, so the helper reproduces the literal
      // half; pass them explicitly to stand in for the row-flag half — which is
      // the only thing that can be true for a Strava account.
      isSuperUser: isSuperUser(email),
      canApprove: canApprove(email),
      ...over,
    },
  };
};

// Records every filter the route applies, so "did it scope the query to this
// athlete" is checkable without a database.
type Op = { table: string; op: string; patch?: Record<string, unknown>; filters: Array<[string, unknown[]]> };
let ops: Op[] = [];
let rows: unknown[] = [];
let selected: Record<string, unknown> | null = null;
// Errors handed to successive maybeSingle() calls — a column a select names but
// the database doesn't have yet.
let selectErrors: unknown[] = [];

// auth/me stamps last_seen_at in `after()`, which only exists inside a real
// request scope. Run the callback on the spot so the stamp stays assertable.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (fn: () => unknown) => { void fn(); },
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const record: Op = { table, op: 'select', filters: [] };
      ops.push(record);
      const track = (fn: string) => (...args: unknown[]) => {
        record.filters.push([fn, args]);
        return chain;
      };
      const chain: Record<string, unknown> = {
        select: track('select'),
        update: (patch: Record<string, unknown>) => {
          record.op = 'update';
          record.patch = patch;
          return chain;
        },
        order: track('order'),
        limit: track('limit'),
        eq: track('eq'),
        in: track('in'),
        or: track('or'),
        is: track('is'),
        maybeSingle: () => {
          const error = selectErrors.shift() ?? null;
          return Promise.resolve({ data: error ? null : selected, error });
        },
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return chain;
    },
  }),
}));

const { GET: me } = await import('@/app/api/auth/me/route');
const { GET: activities } = await import('@/app/api/activities/route');
const { GET: activityDetails } = await import('@/app/api/activities/details/route');

beforeEach(() => {
  requireSession.mockReset();
  ops = [];
  rows = [];
  selected = null;
  selectErrors = [];
});

describe('GET /api/auth/me', () => {
  it('401s without a usable session instead of trusting an address', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 401, error: 'Missing bearer token' });
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(res.status).toBe(401);
  });

  // The one non-obvious case: requireSession treats "verified but not a member"
  // as a 403, while for this route that's a legitimate answer — it's the
  // 'viewer' the old code fell through to, and the nav needs A role to render.
  it('answers viewer for a verified account with no membership', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 403, error: 'No membership found for this account' });
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role: 'viewer', membership: 'none', appleLinked: false });
  });

  // The shell's gate. A revoked or not-yet-approved member keeps their ROLE, so
  // role alone reads as "let them in" — which is exactly how such an account used
  // to get the whole signed-in shell. `membership` is the separate answer.
  it('reports membership inactive for an athlete row that is not active', async () => {
    requireSession.mockResolvedValue(session({ athleteStatus: 'invited' }));
    selected = { is_academy: false };
    const res = await me(new Request('https://example.test/api/auth/me'));
    const body = await res.json();
    expect(body.membership).toBe('inactive');
    // Still a runner — the role is not what was taken away.
    expect(body.role).toBe('runner');
  });

  it('returns the session role plus the academy flag, and stamps last_seen_at by id', async () => {
    requireSession.mockResolvedValue(session({ role: 'coach', isStaff: true }));
    selected = { is_academy: true };
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toEqual({ role: 'coach', roles: ['coach'], membership: 'active', approved: true, isAcademy: true, academyOnly: true, isSuper: false, canApprove: false, isCoreRunner: false, qualitySession: false, isClubManager: false, contentLevels: expect.any(Object), appleLinked: false });

    const update = ops.find((o) => o.op === 'update');
    expect(update?.table).toBe('athletes');
    expect(Object.keys(update?.patch || {})).toEqual(['last_seen_at']);
    // By athlete id, never by the email the caller supplied.
    expect(update?.filters).toEqual([['eq', ['id', ME]]]);
  });

  // The shell waits on this route, and every sequential query in it is a full
  // function↔DB round trip. Everything it needs past the session is ONE read.
  it('reads the athlete row once, and answers the story-editor flag from it', async () => {
    requireSession.mockResolvedValue(session());
    selected = { is_academy: false, approved: true, first_seen_at: '2026-01-01T00:00:00Z', is_story_editor: true };
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toMatchObject({ membership: 'active', qualitySession: true });
    // Plus `appleLinked`'s one-column read, issued beside it (parallel, not after it).
    expect(ops.filter((o) => o.op === 'select').map((o) => o.filters[0]?.[1]?.[0])).toEqual(['is_academy, approved, first_seen_at, is_story_editor, group_id', 'apple_sub']);
    // first_seen_at was already set, so the only write is the last_seen stamp.
    expect(ops.filter((o) => o.op === 'update').map((o) => Object.keys(o.patch || {}))).toEqual([['last_seen_at']]);
  });

  it('stamps first_seen_at only when the read saw it empty, guarded by is-null', async () => {
    requireSession.mockResolvedValue(session());
    selected = { is_academy: false, approved: true, first_seen_at: null };
    await me(new Request('https://example.test/api/auth/me'));
    // It's the second write inside after(), behind the first one's await.
    await new Promise((r) => setTimeout(r, 0));
    const first = ops.find((o) => o.op === 'update' && o.patch && 'first_seen_at' in o.patch);
    // `select('id')`: which request won the stamp — the one that tells an academy trainee's coaches.
    expect(first?.filters).toEqual([['eq', ['id', ME]], ['is', ['first_seen_at', null]], ['select', ['id']]]);
  });

  // A column the full select names but this database doesn't have yet (no 129,
  // say) must not cost anyone their membership or their academy entry.
  it('falls back to the membership columns when the full read fails', async () => {
    requireSession.mockResolvedValue(session());
    selectErrors = [{ code: '42703', message: 'column athletes.is_story_editor does not exist' }];
    selected = { is_academy: true, approved: true };
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toMatchObject({ membership: 'active', isAcademy: true, qualitySession: false });
    const selects = ops.filter((o) => o.op === 'select').map((o) => o.filters[0]?.[1]?.[0]);
    expect(selects).toEqual(['is_academy, approved, first_seen_at, is_story_editor, group_id', 'apple_sub', 'is_academy, approved, group_id']);
    // The fallback knows nothing about first_seen_at, so it must not stamp it.
    expect(ops.some((o) => o.op === 'update' && o.patch && 'first_seen_at' in o.patch)).toBe(false);
  });

  it('serves a legacy coaches-only account, which has no athletes row to read', async () => {
    requireSession.mockResolvedValue(session({ athleteId: null, role: 'coach', isStaff: true }));
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toEqual({ role: 'coach', roles: ['coach'], membership: 'active', isSuper: false, canApprove: false, isCoreRunner: false, qualitySession: false, appleLinked: false });
    // Nothing to select or stamp — and stamping by a null id would touch rows.
    expect(ops).toHaveLength(0);
  });

  // A missing is_academy column must not cost someone their nav.
  it('reports isAcademy false when the flag can not be read', async () => {
    requireSession.mockResolvedValue(session());
    selected = null;
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toEqual({ role: 'runner', roles: ['runner'], membership: 'active', approved: true, isAcademy: false, academyOnly: false, isSuper: false, canApprove: false, isCoreRunner: false, qualitySession: false, isClubManager: false, contentLevels: expect.any(Object), appleLinked: false });
  });

  // The view-as control was deciding "is this the super user" client-side, off
  // whatever address localStorage held — a Strava athlete's synthetic
  // …@strava.madregot.local answers no, and the switcher vanishes. This is the
  // authoritative answer, so it comes off the verified session and from nothing
  // the caller can write.
  it('flags the super user from the session email', async () => {
    requireSession.mockResolvedValue(session({ email: SUPER_USER_EMAIL }));
    selected = { is_academy: false };
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toMatchObject({ isSuper: true });
  });

  // The case the email literal cannot express, and the reason migration 084
  // exists: a Strava-only account whose address is synthetic. Nothing about
  // …@strava.madregot.local will ever match SUPER_USER_EMAIL, so before the row
  // flag the honest answer was "no" and the switcher stayed hidden.
  it('flags a Strava account whose address can never match a literal', async () => {
    const strava = 'strava_106828158@strava.madregot.local';
    expect(isSuperUser(strava)).toBe(false);
    requireSession.mockResolvedValue(
      session({ email: strava, isSuperUser: true, canApprove: true }),
    );
    selected = { is_academy: false };
    const res = await me(new Request('https://example.test/api/auth/me'));
    expect(await res.json()).toMatchObject({ isSuper: true, canApprove: true });
  });

  // Both keys must always be present. JSON.stringify drops an undefined value
  // entirely, so a session resolved without them would omit the keys rather than
  // answer false — and a client reading `body.canApprove` would hide a control
  // for a reason that looks identical to a real denial.
  it('always answers both flags, never omits them', async () => {
    const user = { ...session().user } as Record<string, unknown>;
    delete user.isSuperUser;
    delete user.canApprove;
    requireSession.mockResolvedValue({ ok: true, user });
    selected = { is_academy: false };
    const body = await (await me(new Request('https://example.test/api/auth/me'))).json();
    expect(body).toHaveProperty('isSuper', false);
    expect(body).toHaveProperty('canApprove', false);
  });
});

describe('GET /api/activities', () => {
  const get = (qs = '') => activities(new Request(`https://example.test/api/activities${qs}`));

  it('refuses a runner asking for somebody else, which used to just work', async () => {
    requireSession.mockResolvedValue(session());
    const res = await get(`?athleteId=${OTHER}`);
    expect(res.status).toBe(403);
    // The point: no query ran at all, so nothing leaked on the way to the 403.
    expect(ops).toHaveLength(0);
  });

  it('scopes a runner asking for themselves to their own rows', async () => {
    requireSession.mockResolvedValue(session());
    rows = [{ id: 'a1', athlete_id: ME, athletes: { name: 'Runner' } }];
    const res = await get(`?athleteId=${ME}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ activities: [{ id: 'a1', athlete_id: ME, athlete_name: 'Runner' }] });
    expect(ops[0].filters).toContainEqual(['eq', ['athlete_id', ME]]);
  });

  // Omitting the id means "the whole club", so it can't be open to a runner.
  it('refuses a runner who omits the id', async () => {
    requireSession.mockResolvedValue(session());
    const res = await get();
    expect(res.status).toBe(403);
    expect(ops).toHaveLength(0);
  });

  it('lets staff omit the id for the club-wide list', async () => {
    requireSession.mockResolvedValue(session({ role: 'coach', isStaff: true }));
    rows = [{ id: 'a1', athlete_id: OTHER, athletes: { name: 'Someone' } }];
    const res = await get();
    expect(res.status).toBe(200);
    expect(ops[0].filters.some(([fn, args]) => fn === 'eq' && args[0] === 'athlete_id')).toBe(false);
  });

  it('401s an anonymous caller rather than answering for an athlete id', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 401, error: 'Missing bearer token' });
    const res = await get(`?athleteId=${ME}`);
    expect(res.status).toBe(401);
    expect(ops).toHaveLength(0);
  });

  // `limit` exists so a caller that only needs "does this athlete have any runs"
  // (/dashboard/profile) stops downloading 200 rows of splits/laps JSONB for a
  // boolean. It may only ever make the page SMALLER than the old fixed 200.
  const limitArg = () => ops[0].filters.find(([fn]) => fn === 'limit')?.[1][0];

  it('defaults to the 200 rows it always returned', async () => {
    requireSession.mockResolvedValue(session());
    await get(`?athleteId=${ME}`);
    expect(limitArg()).toBe(200);
  });

  it('honours a smaller limit', async () => {
    requireSession.mockResolvedValue(session());
    await get(`?athleteId=${ME}&limit=1`);
    expect(limitArg()).toBe(1);
  });

  it('clamps a bigger limit down to 200, so it can never widen the response', async () => {
    requireSession.mockResolvedValue(session());
    await get(`?athleteId=${ME}&limit=5000`);
    expect(limitArg()).toBe(200);
  });

  it('falls back to 200 for junk, zero, and negatives', async () => {
    for (const raw of ['abc', '0', '-5', '', 'NaN', 'Infinity']) {
      ops = [];
      requireSession.mockResolvedValue(session());
      await get(`?athleteId=${ME}&limit=${raw}`);
      expect(limitArg(), `limit=${raw}`).toBe(200);
    }
  });

  it('floors a fractional limit rather than passing it through', async () => {
    requireSession.mockResolvedValue(session());
    await get(`?athleteId=${ME}&limit=2.9`);
    expect(limitArg()).toBe(2);
  });

  // `scope=self` exists because staff are widened to the whole club even when
  // they name an athlete, and the personal screens (dashboard, profile) then
  // filter client-side — which is silently wrong for a coach who ALSO runs:
  // their own rows have to be inside the club's newest `limit` to survive the
  // filter, so a busy week could show the club's admin "0 runs this week".
  const scopedToMe = () => ops[0].filters.some(([fn, args]) => fn === 'eq' && args[0] === 'athlete_id' && args[1] === ME);

  it('scopes staff to their own rows when they ask for scope=self', async () => {
    requireSession.mockResolvedValue(session({ role: 'coach', isStaff: true }));
    rows = [{ id: 'a1', athlete_id: ME, athletes: { name: 'Coach Who Runs' } }];
    const res = await get(`?athleteId=${ME}&scope=self`);
    expect(res.status).toBe(200);
    expect(scopedToMe()).toBe(true);
  });

  // The bug it was written for: one row is only enough to answer "do I have any
  // activities" if that row is guaranteed to be the caller's.
  it('lets staff combine scope=self with a tiny limit', async () => {
    requireSession.mockResolvedValue(session({ role: 'admin', isStaff: true }));
    await get(`?athleteId=${ME}&scope=self&limit=1`);
    expect(scopedToMe()).toBe(true);
    expect(limitArg()).toBe(1);
  });

  it('still widens staff to the club when they do not ask for scope=self', async () => {
    requireSession.mockResolvedValue(session({ role: 'coach', isStaff: true }));
    await get(`?athleteId=${ME}`);
    expect(scopedToMe()).toBe(false);
  });

  // Narrowing only. Anything other than the exact opt-in leaves the old
  // behaviour alone rather than half-applying it.
  it('ignores a scope value that is not exactly self', async () => {
    for (const raw of ['club', 'all', 'SELF', 'self ', '1', 'true', '']) {
      ops = [];
      requireSession.mockResolvedValue(session({ role: 'coach', isStaff: true }));
      await get(`?athleteId=${ME}&scope=${encodeURIComponent(raw)}`);
      expect(scopedToMe(), `scope=${raw}`).toBe(false);
    }
  });

  // The parameter must not become a way to READ more than before — a runner is
  // already pinned to their own id, and asking for the club is still a 403.
  it('cannot widen a runner past their own rows', async () => {
    requireSession.mockResolvedValue(session());
    await get(`?athleteId=${ME}&scope=club`);
    expect(scopedToMe()).toBe(true);

    ops = [];
    requireSession.mockResolvedValue(session());
    const res = await get('?scope=self');
    expect(res.status).toBe(403);
    expect(ops).toHaveLength(0);
  });

  // scope=self is about which rows come back, not who may ask — a runner naming
  // somebody else is still refused before any query runs.
  it('does not let scope=self smuggle in another athlete', async () => {
    requireSession.mockResolvedValue(session());
    const res = await get(`?athleteId=${OTHER}&scope=self`);
    expect(res.status).toBe(403);
    expect(ops).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

/**
 * This route's scope was WIDENED on purpose (2026-09-03): tapping a teammate's
 * run in the club feed now opens the same detail view the runner sees, so it
 * gates on club membership rather than self-or-staff. That's a product
 * decision about a response containing a full GPS trace, so the two halves of
 * it are pinned here — a club member gets in, and a caller without a verified
 * session still doesn't.
 */
describe('GET /api/activities/details', () => {
  const ACTIVITY = '33333333-3333-3333-3333-333333333333';
  const get = (qs: string) =>
    activityDetails(new Request(`https://example.test/api/activities/details${qs}`));

  it('lets a club-mate open another athlete’s run', async () => {
    requireSession.mockResolvedValue(session());
    selected = { id: ACTIVITY, athlete_id: OTHER, gps_points: [{ lat: 1, lng: 2 }], splits: [], athletes: { name: 'Someone' } };
    const res = await get(`?activityId=${ACTIVITY}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    // The route reaches a club-mate minus its first/last 200 m (settings rev 3,
    // lib/privacy/route-trim.ts); a one-point route has no middle, so nothing.
    expect(body.gpsPoints).toEqual([]);
    // The summary row rides along so a detail page holding only an id doesn't
    // need a second request — and the trace isn't repeated inside it.
    expect(body.activity).toMatchObject({ id: ACTIVITY, athlete_name: 'Someone' });
    expect(body.activity.gps_points).toBeUndefined();
  });

  // Start/finish privacy zone (settings rev 3): 2 km north, a point every ~50 m.
  const LINE = Array.from({ length: 41 }, (_, i) => ({ lat: 32 + i * 0.00045, lng: 34.8 }));
  it('trims the first/last 200 m for a club-mate, never for the runner or staff', async () => {
    requireSession.mockResolvedValue(session());
    selected = { id: ACTIVITY, athlete_id: OTHER, gps_points: LINE, splits: [], athletes: { name: 'Someone' } };
    const mate = await (await get(`?activityId=${ACTIVITY}`)).json();
    expect(mate.gpsPoints.length).toBeGreaterThan(1);
    expect(mate.gpsPoints.length).toBeLessThan(LINE.length);
    expect(mate.gpsPoints).not.toContainEqual(LINE[0]);
    expect(mate.gpsPoints).not.toContainEqual(LINE[LINE.length - 1]);

    selected = { id: ACTIVITY, athlete_id: ME, gps_points: LINE, splits: [], athletes: { name: 'Me' } };
    expect((await (await get(`?activityId=${ACTIVITY}`)).json()).gpsPoints).toHaveLength(LINE.length);

    requireSession.mockResolvedValue(session({ role: 'coach', isStaff: true }));
    selected = { id: ACTIVITY, athlete_id: OTHER, gps_points: LINE, splits: [], athletes: { name: 'Someone' } };
    expect((await (await get(`?activityId=${ACTIVITY}`)).json()).gpsPoints).toHaveLength(LINE.length);
  });

  it('401s an anonymous caller — club-visible is not public', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 401, error: 'Missing bearer token' });
    const res = await get(`?activityId=${ACTIVITY}`);
    expect(res.status).toBe(401);
    expect(ops).toHaveLength(0);
  });

  it('403s a verified account that belongs to no club', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 403, error: 'No membership found for this account' });
    const res = await get(`?activityId=${ACTIVITY}`);
    expect(res.status).toBe(403);
    expect(ops).toHaveLength(0);
  });

  it('400s without an activityId rather than answering with an arbitrary run', async () => {
    requireSession.mockResolvedValue(session());
    const res = await get('');
    expect(res.status).toBe(400);
    expect(ops).toHaveLength(0);
  });

  // athleteId is optional now (a feed card only has the activity uuid), but when
  // it IS passed it must still narrow the lookup — that's how a legacy numeric
  // garmin/strava id stays unambiguous between two athletes.
  it('narrows the lookup when an athleteId is supplied', async () => {
    requireSession.mockResolvedValue(session());
    selected = { id: ACTIVITY, athlete_id: ME, splits: [] };
    await get(`?activityId=${ACTIVITY}&athleteId=${ME}`);
    expect(ops[0].filters).toContainEqual(['eq', ['athlete_id', ME]]);
  });

  it('404s an activity that is not there', async () => {
    requireSession.mockResolvedValue(session());
    selected = null;
    const res = await get(`?activityId=${ACTIVITY}`);
    expect(res.status).toBe(404);
  });
});
